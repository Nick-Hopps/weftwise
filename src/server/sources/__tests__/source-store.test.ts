import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

let tmpDir: string;

const sourceRepoMocks = vi.hoisted(() => ({
  getSourceByIdentity: vi.fn(),
  getSource: vi.fn(),
  upsertSource: vi.fn(),
  insertSourceOrGetWinner: vi.fn(),
  recordSourceSidecarCleanup: vi.fn(),
}));

vi.mock('../../config/env', () => ({
  vaultPath: (...segs: string[]) => path.join(tmpDir, ...segs),
}));

vi.mock('../../db/repos/sources-repo', () => ({
  listSourcesByHash: () => [sourceRepoMocks.getSourceByIdentity()].filter(Boolean),
  getSourceByFilename: () => null,
  getSourceByIdentity: (...args: unknown[]) => sourceRepoMocks.getSourceByIdentity(...args),
  getSource: (...args: unknown[]) => sourceRepoMocks.getSource(...args),
  upsertSource: (...args: unknown[]) => sourceRepoMocks.upsertSource(...args),
  insertSourceOrGetWinner: (...args: unknown[]) => sourceRepoMocks.insertSourceOrGetWinner(...args),
  recordSourceSidecarCleanup: (...args: unknown[]) => sourceRepoMocks.recordSourceSidecarCleanup(...args),
}));

describe('updateSourceChunks', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-test-'));
    sourceRepoMocks.getSourceByIdentity.mockReset().mockReturnValue(null);
    sourceRepoMocks.getSource.mockReset().mockReturnValue(null);
    sourceRepoMocks.upsertSource.mockReset();
    sourceRepoMocks.insertSourceOrGetWinner.mockReset().mockImplementation((source) => ({
      source,
      inserted: true,
    }));
    sourceRepoMocks.recordSourceSidecarCleanup.mockReset();
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('把 chunks 写入既有 metadata sidecar', async () => {
    const { saveRawSource, updateSourceChunks, getSourceMetadata } = await import('../source-store');
    const { id } = saveRawSource({ id: 'sub1', slug: 'general' }, 'a.txt', 'hello');
    updateSourceChunks(id, [{ id: 'c0', heading: '', text: 'hello', tokenCount: 1 }]);
    const meta = getSourceMetadata(id);
    expect(meta).not.toBeNull();
    expect((meta as { chunks: unknown[] }).chunks).toEqual([
      { id: 'c0', heading: '', text: 'hello', tokenCount: 1 },
    ]);
  });

  it('URL Source 只写 sidecar/DB，不创建 raw HTML，并按规范化 URL 幂等', async () => {
    const { saveUrlSource, getSourceMetadata } = await import('../source-store');
    const subject = { id: 'sub1', slug: 'general' };

    const first = saveUrlSource(subject, 'https://example.com/article');
    sourceRepoMocks.getSourceByIdentity.mockReturnValue({
      id: first.id,
      subjectId: subject.id,
      filename: first.filename,
      contentHash: first.contentHash,
      parsedAt: null,
      metadataJson: JSON.stringify({ kind: 'url', originUrl: 'https://example.com/article' }),
    });
    const second = saveUrlSource(subject, 'https://example.com/article');

    expect(second).toMatchObject({ id: first.id, filename: first.filename, created: false });
    expect(fs.existsSync(path.join(tmpDir, 'raw', 'general', first.filename))).toBe(false);
    expect(getSourceMetadata(first.id)).toMatchObject({
      kind: 'url',
      originUrl: 'https://example.com/article',
      filename: first.filename,
    });
    expect(sourceRepoMocks.insertSourceOrGetWinner).toHaveBeenCalledTimes(1);
  });

  it('把 worker 解析到的网页标题和描述同时写回 sidecar 与 SQLite cache', async () => {
    const { saveUrlSource, updateSourcePresentation, getSourceMetadata } = await import('../source-store');
    const subject = { id: 'sub1', slug: 'general' };
    const saved = saveUrlSource(subject, 'https://example.com/article');
    const source = {
      id: saved.id,
      subjectId: subject.id,
      filename: saved.filename,
      contentHash: saved.contentHash,
      parsedAt: null,
      metadataJson: JSON.stringify(getSourceMetadata(saved.id)),
    };
    sourceRepoMocks.getSource.mockReturnValue(source);

    updateSourcePresentation(saved.id, {
      title: ' Example article ',
      description: ' A useful summary. ',
    });

    expect(getSourceMetadata(saved.id)).toMatchObject({
      title: 'Example article',
      description: 'A useful summary.',
    });
    expect(sourceRepoMocks.upsertSource).toHaveBeenLastCalledWith(expect.objectContaining({
      id: saved.id,
      metadataJson: expect.stringContaining('Example article'),
    }));
  });

  it('raw Source 保存时写入网页标题与描述（sidecar + SQLite metadata cache）', async () => {
    const { saveRawSource, getSourceMetadata } = await import('../source-store');
    const { id } = saveRawSource({ id: 'sub1', slug: 'general' }, 'web-a-1234.md', '# A\n\nbody', {
      presentation: { title: '  网页  标题 ', description: ' 一句话描述 ' },
    });

    expect(getSourceMetadata(id)).toMatchObject({
      title: '网页 标题',
      description: '一句话描述',
    });
    expect(sourceRepoMocks.insertSourceOrGetWinner).toHaveBeenLastCalledWith(
      expect.objectContaining({ metadataJson: expect.stringContaining('网页 标题') }),
    );
  });

  it('内容去重命中已有 Source 时不新写 sidecar，保留既有展示字段', async () => {
    const { saveRawSource, getSourceMetadata } = await import('../source-store');
    const subject = { id: 'sub1', slug: 'general' };
    const first = saveRawSource(subject, 'web-a-1234.md', '# A\n\nbody', {
      presentation: { title: '原标题', description: '原描述' },
    });
    sourceRepoMocks.getSourceByIdentity.mockReturnValue({
      id: first.id,
      subjectId: subject.id,
      filename: 'web-a-1234.md',
      contentHash: first.contentHash,
      parsedAt: null,
      metadataJson: JSON.stringify(getSourceMetadata(first.id)),
    });

    const second = saveRawSource(subject, 'web-a-1234.md', '# A\n\nbody', {
      presentation: { title: '新标题', description: '新描述' },
    });

    expect(second).toMatchObject({ id: first.id, created: false });
    expect(getSourceMetadata(first.id)).toMatchObject({ title: '原标题', description: '原描述' });
  });

  it('把 URL 清洗正文的有界预览与余文分别写入 sidecar，不扩大 SQLite metadata cache', async () => {
    const {
      saveUrlSource,
      updateUrlSourceReaderText,
      getSourceMetadata,
    } = await import('../source-store');
    const subject = { id: 'sub1', slug: 'general' };
    const saved = saveUrlSource(subject, 'https://example.com/article');
    const cleanText = `# Example\n\n${'正文'.repeat(60_000)}`;

    updateUrlSourceReaderText(saved.id, cleanText);

    const meta = getSourceMetadata(saved.id) as {
      readerText: string;
      readerTextTruncated: boolean;
    };
    expect(meta.readerText).toBe(cleanText.slice(0, 120_000));
    expect(meta.readerTextTruncated).toBe(true);
    expect(meta).toHaveProperty('readerTextTail', cleanText.slice(120_000));
    expect(sourceRepoMocks.upsertSource).not.toHaveBeenCalled();
  });

  it('重新抓取先原子保存完整正文，预览避开代理对，短文覆盖清除旧尾部', async () => {
    const store = await import('../source-store');
    const reader = await import('../source-reader');
    const subject = { id: 'sub1', slug: 'general' };
    const saved = store.saveUrlSource(subject, 'https://example.com/reference');
    const prefix = '    ' + 'a'.repeat(119_995);
    const full = prefix + '🧮 末尾 0.004 英寸';
    store.updateUrlSourceReaderText(saved.id, full);
    expect(reader.readUrlSourceReaderContent(saved.id)).toEqual({ text: prefix, truncated: true });
    expect(reader.readUrlSourceIngestText(saved.id)).toBe(full);
    const meta = store.getSourceMetadata(saved.id)!;
    sourceRepoMocks.getSource.mockReturnValue({ ...saved, metadataJson: '{}' });
    store.updateSourcePresentation(saved.id, { title: '标题' });
    const cached = JSON.parse(sourceRepoMocks.upsertSource.mock.calls[0][0].metadataJson);
    expect(cached).not.toHaveProperty('readerTextTail');
    expect(cached).not.toHaveProperty('readerText');
    expect(reader.readUrlSourceIngestText(saved.id)).toBe(full);
    expect(meta.readerTextTail).toBe('🧮 末尾 0.004 英寸');
    store.updateUrlSourceReaderText(saved.id, '    短文');
    expect(reader.readUrlSourceIngestText(saved.id)).toBe('    短文');
    expect(store.getSourceMetadata(saved.id)).not.toHaveProperty('readerTextTail');
    expect(reader.readUrlSourceReaderContent(saved.id)).toEqual({ text: '    短文', truncated: false });
    expect(() => store.updateUrlSourceReaderText('missing', '新正文')).toThrow(/资料|正文/);
  });

  it('sidecar 不存在时静默跳过（best-effort）', async () => {
    const { updateSourceChunks } = await import('../source-store');
    expect(() => updateSourceChunks('nonexistent-id', [])).not.toThrow();
  });

  it('组合唯一冲突的 loser 删除自己的 sidecar 并复用 winner ID', async () => {
    sourceRepoMocks.insertSourceOrGetWinner.mockImplementation((candidate) => ({
      source: { ...(candidate as Record<string, unknown>), id: 'winner-id' },
      inserted: false,
    }));
    const { saveRawSource } = await import('../source-store');

    const result = saveRawSource({ id: 'sub1', slug: 'general' }, 'a.txt', 'hello');

    expect(result).toMatchObject({ id: 'winner-id', created: false });
    expect(fs.readdirSync(path.join(tmpDir, '.llm-wiki', 'sources', 'general'))).toEqual([]);
    expect(fs.readFileSync(path.join(tmpDir, 'raw', 'general', 'a.txt'), 'utf-8')).toBe('hello');
  });

  it('DB 写入失败时删除候选 sidecar 并恢复原 raw 文件', async () => {
    const rawDir = path.join(tmpDir, 'raw', 'general');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(path.join(rawDir, 'a.txt'), 'previous');
    sourceRepoMocks.insertSourceOrGetWinner.mockImplementation(() => {
      throw new Error('db failed');
    });
    const { saveRawSource } = await import('../source-store');

    expect(() => saveRawSource(
      { id: 'sub1', slug: 'general' },
      'a.txt',
      'replacement',
    )).toThrow('db failed');
    expect(fs.readFileSync(path.join(rawDir, 'a.txt'), 'utf-8')).toBe('previous');
    expect(fs.readdirSync(path.join(tmpDir, '.llm-wiki', 'sources', 'general'))).toEqual([]);
  });

  it('sidecar 写入失败时恢复原 raw 并删除半成品', async () => {
    const rawDir = path.join(tmpDir, 'raw', 'general');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(path.join(rawDir, 'a.txt'), 'previous');
    const originalWrite = fs.writeFileSync;
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
      if (String(file).endsWith('.json')) {
        originalWrite(file, '{', options as never);
        throw new Error('disk full');
      }
      return originalWrite(file, data, options as never);
    });
    const { saveRawSource } = await import('../source-store');

    expect(() => saveRawSource(
      { id: 'sub1', slug: 'general' },
      'a.txt',
      'replacement',
    )).toThrow('disk full');
    writeSpy.mockRestore();
    expect(fs.readFileSync(path.join(rawDir, 'a.txt'), 'utf-8')).toBe('previous');
    expect(fs.readdirSync(path.join(tmpDir, '.llm-wiki', 'sources', 'general'))).toEqual([]);
  });

  it('新版本 raw 写入中途失败时清理半成品并保留原文件', async () => {
    const rawDir = path.join(tmpDir, 'raw', 'general');
    const rawFile = path.join(rawDir, 'a.txt');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.writeFileSync(rawFile, 'previous');
    const originalWrite = fs.writeFileSync;
    let failed = false;
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
      if (typeof file === 'number' && !failed) {
        failed = true;
        originalWrite(file, 'partial');
        throw new Error('disk full during raw write');
      }
      return originalWrite(file, data, options as never);
    });
    const { saveRawSource } = await import('../source-store');

    expect(() => saveRawSource(
      { id: 'sub1', slug: 'general' },
      'a.txt',
      'replacement',
    )).toThrow('disk full during raw write');
    writeSpy.mockRestore();
    expect(fs.readFileSync(rawFile, 'utf-8')).toBe('previous');
    expect(fs.readdirSync(rawDir)).toEqual(['a.txt']);
  });

  it('并发 loser sidecar 删除失败时写入持久化补偿记录', async () => {
    sourceRepoMocks.insertSourceOrGetWinner.mockImplementation((candidate) => ({
      source: { ...(candidate as Record<string, unknown>), id: 'winner-id' },
      inserted: false,
    }));
    const rmSpy = vi.spyOn(fs, 'rmSync').mockImplementationOnce(() => {
      throw new Error('permission denied');
    });
    const { saveRawSource } = await import('../source-store');

    const result = saveRawSource({ id: 'sub1', slug: 'general' }, 'a.txt', 'hello');

    rmSpy.mockRestore();
    expect(result.id).toBe('winner-id');
    expect(sourceRepoMocks.recordSourceSidecarCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ winnerId: 'winner-id', subjectSlug: 'general', filename: 'a.txt' }),
    );
  });
});
