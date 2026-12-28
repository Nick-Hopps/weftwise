import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSourcesForPage: vi.fn(),
  getSourceMetadata: vi.fn(),
  getRawSourceContent: vi.fn(),
}));

vi.mock('../../db/repos/sources-repo', () => ({
  getSourcesForPage: (...args: unknown[]) => mocks.getSourcesForPage(...args),
}));

vi.mock('../source-store', () => ({
  SOURCE_READER_TEXT_CAP: 120_000,
  getSourceMetadata: (...args: unknown[]) => mocks.getSourceMetadata(...args),
  getRawSourceContent: (...args: unknown[]) => mocks.getRawSourceContent(...args),
}));

describe('readPageSources URL Source', () => {
  beforeEach(() => {
    mocks.getRawSourceContent.mockReset();
    mocks.getSourceMetadata.mockReset().mockReturnValue({
      savedAt: '2026-07-20T00:00:00Z',
      readerText: '# Example\n\nReader body.',
      readerTextTruncated: true,
    });
    mocks.getSourcesForPage.mockReset().mockReturnValue([{
      id: 'src-url',
      subjectId: 'sub-1',
      filename: 'web-example.html',
      contentHash: 'hash',
      parsedAt: null,
      metadataJson: JSON.stringify({ kind: 'url', originUrl: 'https://example.com/a' }),
    }]);
  });

  it('旧截断记录和拼接的历史片段仅可预览，不能冒充完整原文', async () => {
    const { readUrlSourceIngestText, readUrlSourceReaderContent } = await import('../source-reader');
    expect(readUrlSourceIngestText('src-url')).toBeUndefined();
    mocks.getSourceMetadata.mockReturnValue({ chunks: [{ id: 'c0', text: '片段' }] });
    expect(readUrlSourceIngestText('src-url')).toBeUndefined();
    expect(readUrlSourceReaderContent('src-url').text).toBe('片段');
    mocks.getSourceMetadata.mockReturnValue({ readerText: '旧的完整正文' });
    expect(readUrlSourceIngestText('src-url')).toBe('旧的完整正文');
    mocks.getSourceMetadata.mockReturnValue({ readerText: '缺了一半\ud83e', readerTextTruncated: true });
    expect(readUrlSourceReaderContent('src-url')).toEqual({ text: '缺了一半', truncated: true });
  });

  it('下发远程 sourceUrl，不读取或扫描本地 HTML', async () => {
    const { readPageSources } = await import('../source-reader');

    const docs = readPageSources({ id: 'sub-1', slug: 'general' }, 'page-a');

    expect(docs).toEqual([expect.objectContaining({
      id: 'src-url',
      format: 'html',
      meta: 'Web',
      sourceUrl: 'https://example.com/a',
      text: '# Example\n\nReader body.',
      readerTextTruncated: true,
    })]);
    expect(docs[0]).not.toHaveProperty('htmlSafety');
    expect(mocks.getRawSourceContent).not.toHaveBeenCalled();
  });

  it('旧 URL Source 从 chunks 去除相邻 overlap 后重建阅读正文', async () => {
    mocks.getSourceMetadata.mockReturnValue({
      savedAt: '2026-07-20T00:00:00Z',
      chunks: [
        { id: 'c0', text: `第一段。${'重叠内容'.repeat(10)}` },
        { id: 'c1', text: `${'重叠内容'.repeat(10)}第二段。` },
      ],
    });
    const { readPageSources } = await import('../source-reader');

    const docs = readPageSources({ id: 'sub-1', slug: 'general' }, 'page-a');

    expect(docs[0]?.text).toBe(`第一段。${'重叠内容'.repeat(10)}第二段。`);
    expect(docs[0]?.readerTextTruncated).toBe(false);
  });
});

it('来源按采集时刻与文件名稳定排序，显示标题不替换可追溯的文件名', async () => {
  const { readPageSources } = await import('../source-reader');
  mocks.getSourceMetadata.mockReturnValue({});
  mocks.getSourcesForPage.mockReturnValue(['03', '02', '01'].map(id => ({
    id, subjectId: 'sub-1', parsedAt: '2026-12-16T00:00:' + id + 'Z', filename: 'v' + id + '.txt',
    metadataJson: JSON.stringify({ title: 'Edit ' + id }),
  })));
  const docs = readPageSources({ id: 'sub-1', slug: 'general' }, 'page-a');
  expect(docs.map(d => d.name)).toEqual(['v01.txt', 'v02.txt', 'v03.txt']);
  expect(docs[1]).toMatchObject({ title: 'Edit 02', name: 'v02.txt' });
});

it('失配的跨主题来源关系不读取旁路文件', async () => {
  const { readPageSources } = await import('../source-reader');
  mocks.getSourcesForPage.mockReturnValue([{ id: 'other', subjectId: 'sub-2', filename: 'notes.md' }]);
  mocks.getSourceMetadata.mockClear();
  expect(readPageSources({ id: 'sub-1', slug: 'general' }, 'page-a')).toEqual([]);
  expect(mocks.getSourceMetadata).not.toHaveBeenCalled();
});
