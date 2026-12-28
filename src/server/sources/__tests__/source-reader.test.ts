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

describe('信息栏的实际资料和手写出处', () => {
  const file = (id: string, filename: string, meta: object, subjectId = 's1') => ({
    id, subjectId, filename, parsedAt: null, contentHash: 'private', metadataJson: JSON.stringify(meta),
  });
  beforeEach(() => {
    mocks.getSourcesForPage.mockReset();
    mocks.getSourceMetadata.mockClear();
    mocks.getRawSourceContent.mockClear();
  });

  it.each(['https://', '//', 'http://', '参考 https://', 'https://example.org/doc https://'])('截断标题不能显示网址中的身份 %s', async prefix => {
    const { readPageSourceInfo } = await import('../source-reader');
    const { normalizeSourcePresentation, SOURCE_TITLE_MAX_LENGTH: limit } = await import('../source-presentation');
    for (const secret of ['alice:private', 'alice:1234', 'alice']) {
      const topic = '中'.repeat(limit - prefix.length - secret.length - 1) + ' ' + prefix + secret + '@example.org/doc';
      const { title } = normalizeSourcePresentation({ title: topic });
      expect(title).toHaveLength(limit);
      mocks.getSourcesForPage.mockReturnValue([
        file('brief', 'prompt-example.md', { kind: 'prompt', title, topic }),
        file('old', 'old.md', { kind: 'prompt', title }),
        file('pdf', 'guide.pdf', { title }),
        file('web', 'remote.html', { title, kind: 'url', originUrl: 'https://example.org' }),
        file('snap', 'copy.md', { title, snapshotUrl: 'https://example.org/' }),
      ]);
      const rows = readPageSourceInfo({ id: 's1', slug: 's1' }, 'entry', []);
      expect(rows).toHaveLength(5);
      for (const row of rows) {
        if (row.kind === 'manual') throw new Error('应按索引返回真实资料');
        expect(row.title).toMatch(/^中{200}/);
        expect(row.title!.length).toBeLessThanOrEqual(limit);
        expect(row.title).not.toMatch(/alice|private/);
      }
    }
  });

  it('保留与主题不同的标题和长度恰好到上限的普通标题', async () => {
    const { readPageSourceInfo } = await import('../source-reader');
    const title = '中'.repeat(300);
    mocks.getSourcesForPage.mockReturnValue([
      file('a', 'prompt-a.md', { kind: 'prompt', title, topic: '另有主题' }),
      file('b', 'prompt-b.md', { kind: 'prompt', title: '阅读材料', topic: 'https://alice:private@example.org' }),
    ]);
    expect(readPageSourceInfo({ id: 's1', slug: 's1' }, 'entry', []).map(s => s.kind === 'manual' ? undefined : s.title)).toEqual([title, '阅读材料']);
  });

  it('只读索引。按明确地址、文件名或唯一标题合并，保留手写出处及未列入页头的原件', async () => {
    const { readPageSourceInfo } = await import('../source-reader');
    const full = 'https://example.org/report?secret=private#private';
    mocks.getSourcesForPage.mockReturnValue([
      file('pdf', 'table.pdf', { title: '实验报告', description: 'private' }),
      file('snap', 'web-snapshot.md', { title: '勘误', snapshotUrl: full }),
      file('web', 'web-article.html', { kind: 'url', originUrl: 'https://web.example.org/guide', readerText: 'private' }),
      file('other', 'private.txt', {}, 's2'),
      file('brief', 'prompt-study.md', { kind: 'prompt', title: '研究范围', topic: 'private' }),
    ]);
    const rows = readPageSourceInfo({ id: 's1', slug: 's1' }, 'entry', [full, 'raw/s1/table.pdf', '实验报告', '手写书目', '手写书目']);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ kind: 'snapshot', id: 'snap', title: '勘误', urlLabel: 'https://example.org/report…' });
    expect(rows[1]).toMatchObject({ kind: 'file', id: 'pdf', title: '实验报告', name: 'table.pdf' });
    expect(rows[2]).toEqual({ kind: 'manual', name: '手写书目' });
    expect(rows).toContainEqual(expect.objectContaining({ kind: 'prompt', id: 'brief', title: '研究范围' }));
    expect(rows).toContainEqual(expect.objectContaining({ kind: 'url', id: 'web', urlLabel: 'https://web.example.org/guide' }));
    expect(JSON.stringify(rows)).not.toMatch(/private|secret|metadataJson|readerText|contentHash/);
    expect(mocks.getSourcesForPage).toHaveBeenCalledWith('s1', 'entry');
    expect(mocks.getSourceMetadata).not.toHaveBeenCalled();
    expect(mocks.getRawSourceContent).not.toHaveBeenCalled();
  });

  it('手写地址不按文件尾名或删参数后的路径冒认，同标题和缺来源标记的快照不猜归属', async () => {
    const { readPageSourceInfo } = await import('../source-reader');
    mocks.getSourcesForPage.mockReturnValue([
      file('one', 'a.pdf', { title: '同名' }), file('two', 'b.pdf', { title: '同名' }),
      file('web', 'web-snapshot.md', { title: '历史页面' }),
      file('unsafe', 'legacy.md', { snapshotUrl: 'http://127.0.0.1/private' }),
      file('token', 'paper.html', { kind: 'url', originUrl: 'https://example.org/a.pdf?paper=one' }),
    ]);
    const manual = ['同名', 'https://example.org/a.pdf?paper=two', 'https://other.org/a.pdf'];
    const rows = readPageSourceInfo({ id: 's1', slug: 's1' }, 'entry', manual);
    expect(rows.slice(0, 3)).toEqual([
      { kind: 'manual', name: '同名' },
      { kind: 'manual', name: 'https://example.org/a.pdf…' },
      { kind: 'manual', name: 'https://other.org/a.pdf' },
    ]);
    expect(rows).toHaveLength(8);
    expect(rows).toContainEqual({ kind: 'file', id: 'web', name: 'web-snapshot.md', title: '历史页面' });
    expect(JSON.stringify(rows)).not.toMatch(/127\.0|private|paper=/);
  });

  it.each(['raw/other/a.pdf', 'raw\\other\\a.pdf', 'raw/s1/missing.pdf', '//example.org/a.pdf'])(
    '明确路径 %s 即使与本主题资料标题相同也不能按标题合并', async entry => {
      const { readPageSourceInfo } = await import('../source-reader');
      mocks.getSourcesForPage.mockReturnValue([file('one', 'local.pdf', { title: entry })]);
      expect(readPageSourceInfo({ id: 's1', slug: 's1' }, 'entry', [entry])).toEqual([
        { kind: 'manual', name: entry },
        { kind: 'file', id: 'one', name: 'local.pdf', title: entry },
      ]);
    },
  );

  it('按原始文件名匹配和去重，展示时才省略查询与片段', async () => {
    const { readPageSourceInfo } = await import('../source-reader');
    const a = 'download?token=private&file=a.pdf';
    const b = 'download?token=secret&file=b.pdf';
    mocks.getSourcesForPage.mockReturnValue([
      file('one', a, { title: 'guide? print now&token=private' }), file('two', b, {}),
    ]);
    expect(readPageSourceInfo({ id: 's1', slug: 's1' }, 'entry', [b, 'raw/s1/' + a, a])).toEqual([
      { kind: 'file', id: 'two', name: 'download…' },
      { kind: 'file', id: 'one', name: 'download…', title: 'guide…' },
    ]);
  });

  it('不同主题路径下的同名手写出处不指向本地原件', async () => {
    const { readPageSourceInfo } = await import('../source-reader');
    mocks.getSourcesForPage.mockReturnValue([file('one', 'a.pdf', { title: '原件' })]);
    expect(readPageSourceInfo({ id: 's1', slug: 's1' }, 'entry', ['raw/other/a.pdf'])).toEqual([
      { kind: 'manual', name: 'raw/other/a.pdf' },
      { kind: 'file', id: 'one', name: 'a.pdf', title: '原件' },
    ]);
  });
});

it.each([
  ['https://example.org/docs/my file.pdf?token=private#secret', 'https://example.org/docs/my%20file.pdf…'],
  ['https://example.org/a?title=two words&token=private', 'https://example.org/a…'],
  ['笔记 https://example.org/docs/my file?token=private#secret', '笔记 https://example.org/docs/my%20file…'],
  ['勘误 https://example.org/a?next=https://private.example/doc', '勘误 https://example.org/a…'],
  ['https://user:two words@example.org/report#private more', 'https://example.org/report…'],
  ['https://example.org/path#two words private', 'https://example.org/path…'],
  ['https:\t//example.org/a?token=private', 'https://example.org/a…'],
  ['https://user:privatehttps:more@example.org/path', 'https://example.org/path'],
  ['标题 https://example.org/a https://user:private@another.org/b?q=secret', '标题 https://example.org…'],
  ['//example.org/docs/my file.pdf?token=private#secret', '//example.org/docs/my%20file.pdf…'],
  ['笔记 //bob:private@example.org/report#secret', '笔记 //example.org/report…'],
  ['https://example.org/a //bob:private@foo.example.com/a?id=secret', 'https://example.org…'],
  ['//example.org/a https://bob:private@foo.example.com/b', '//example.org…'],
  ['//example.org/a //bob:private@foo.example.com/b', '//example.org…'],
  ['//example.org/a?next=//user:private@foo.example/a', '//example.org/a…'],
  ['//[::1]:8443/doc?token=private', '//[::1]:8443/doc…'],
  ['//bob:private@invalid host/path', '…'],
  ['//host.example/docs/name.pdf', '//host.example/docs/name.pdf'],
  ['//example.org:443/doc?auth=private', '//example.org:443/doc…'],
  ['//example.org:80/doc?auth=private', '//example.org:80/doc…'],
  ['手写 /doc?token=private', '手写 /doc…'],
  ['../docs/my file.pdf#private', '../docs/my file.pdf…'],
  ['paper.example.com/?token=private', 'paper.example.com/…'],
  ['guide?auth=private&next=//other.example/paper', 'guide…'],
  ['guide?auth=private', 'guide…'],
  ['C# 参考书', 'C# 参考书'],
  ['Q1? x = y', 'Q1? x = y'],
  ['C# 教程 /doc?token=private', 'C# 教程 /doc…'],
  ['Q1? x = y ../docs/a?token=private', 'Q1? x = y ../docs/a…'],
  ['guide?download&token=private', 'guide…'],
  ['? access_token = private', '…'], ['#   signature   =   private', '…'],
  ['guide? token = private', 'guide…'], ['download? signature = private.pdf', 'download…'],
  ['guide? token = private#fragment', 'guide…'], ['guide? print now = private', 'guide…'],
  ['Q1? x = y guide? token = private', 'Q1? x = y guide…'],
  ['C# 教程 guide# ticket = private', 'C# 教程 guide…'],
  ['Q1? x = y & key = private', 'Q1…'], ['Q1? x = y # access_token = private', 'Q1? x = y …'],
  ['Q1? α = 1', 'Q1? α = 1'], ['Q1? x = y 的几何解释', 'Q1? x = y 的几何解释'],
  ['C# 教程 ?signature =private', 'C# 教程 …'], ['Q1? x = y #signature =private', 'Q1? x = y …'],
  ['guide? signature =private', 'guide…'], ['读书笔记 #private', '读书笔记 …'],
  ['?&token=private', '…'], ['#&access_token=private', '…'], ['?download now&token=private', '…'],
  ['guide? print now&token=private', 'guide…'], ['guide# print now&access_token=private', 'guide…'],
  ['?download now#private', '…'], ['?=private', '…'], ['#private', '…'], ['?private', '…'],
  ['C# 教程 guide? print now&token=private', 'C# 教程 guide…'],
  ['Q1? x = y guide?&access_token=private', 'Q1? x = y guide…'],
  ['guide? flag & token = private', 'guide…'], ['guide?  next step=private', 'guide…'],
  ['C# 教程 & 实例', 'C# 教程 & 实例'],
  ['guide?download#token=private', 'guide…'],
  ['C# 参考 guide?download&token=private&next=//another.org', 'C# 参考 guide…'],
  ['C# 教程 https://a.example/doc?key=private', 'C# 教程 https://a.example/doc…'],
  ['论文 C# 和 C++ 第 3 章', '论文 C# 和 C++ 第 3 章'],
  ['guide?download', 'guide…'], ['guide#part-2', 'guide…'],
  ['C# 说明 //host.test/r…', 'C# 说明 //host.test/r…'],
  ['手写书目 页 10—12', '手写书目 页 10—12'],
])('来源展示从完整手写地址移除身份、查询和片段 %s', async (raw, expected) => {
  const { sourceLabel } = await import('../source-reader');
  expect(sourceLabel(raw)).toBe(expected);
});
