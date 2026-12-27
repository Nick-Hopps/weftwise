import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockAtomicDelete = vi.hoisted(() => vi.fn());
const mockDeleteFiles = vi.hoisted(() => vi.fn());
const mockListTracked = vi.hoisted(() => vi.fn());
const mockCommit = vi.hoisted(() => vi.fn());
const mockRelease = vi.hoisted(() => vi.fn());

vi.mock('../../db/repos/sources-repo', () => ({
  deleteUnusedSourceAtomic: (...a: unknown[]) => mockAtomicDelete(...a),
}));
vi.mock('../source-store', () => ({
  deleteRawSourceFiles: (...a: unknown[]) => mockDeleteFiles(...a),
}));
vi.mock('../../git/git-service', () => ({
  listTrackedVaultFiles: (...a: unknown[]) => mockListTracked(...a),
  commitVaultChanges: (...a: unknown[]) => mockCommit(...a),
}));
vi.mock('../../wiki/vault-mutex', () => ({
  acquireVaultWriteLock: async () => mockRelease,
}));

import { isUrlKindSource, rollbackUnfetchedUrlSource, sourceVaultPaths } from '../source-rollback';

const SUBJECT = { id: 's1', slug: 'general' };
const URL_SOURCE = {
  id: 'url-src',
  filename: 'web-example.com-a-1234abcd.html',
  metadataJson: JSON.stringify({ kind: 'url', originUrl: 'https://example.com/a' }),
};

beforeEach(() => {
  vi.clearAllMocks();
  mockAtomicDelete.mockReturnValue(true);
  mockListTracked.mockResolvedValue([]);
  mockCommit.mockResolvedValue('sha');
});

describe('isUrlKindSource', () => {
  it('只有显式 kind:url 才算链接型', () => {
    expect(isUrlKindSource(URL_SOURCE)).toBe(true);
    expect(isUrlKindSource({ metadataJson: '{}' })).toBe(false);
    expect(isUrlKindSource({ metadataJson: 'not json' })).toBe(false);
  });

  // 联网核查导入的网页快照是 raw source：带 originUrl 但没有 kind，raw 文件真实存在，不能回滚。
  it('带 originUrl 但无 kind 的网页快照 raw source 不算链接型', () => {
    expect(isUrlKindSource({
      metadataJson: JSON.stringify({ originUrl: 'https://example.com/a' }),
    })).toBe(false);
  });
});

describe('rollbackUnfetchedUrlSource', () => {
  const input = { subject: SUBJECT, source: URL_SOURCE, jobId: 'job-self' };

  it('链接型 + 原子删除成功 → 清文件，未跟踪时不提交', async () => {
    expect(await rollbackUnfetchedUrlSource(input)).toBe(true);
    expect(mockAtomicDelete).toHaveBeenCalledWith({
      sourceId: 'url-src',
      subjectId: 's1',
      exceptJobId: 'job-self',
    });
    expect(mockDeleteFiles).toHaveBeenCalledWith('general', null, 'url-src');
    expect(mockCommit).not.toHaveBeenCalled();
    expect(mockRelease).toHaveBeenCalled();
  });

  // 有引用 / 别的 job 在用，都由那条原子语句判定（真实 DB 用例见 sources-repo-atomic-delete）。
  it('原子删除被守卫挡下 → 不碰文件', async () => {
    mockAtomicDelete.mockReturnValue(false);
    expect(await rollbackUnfetchedUrlSource(input)).toBe(false);
    expect(mockDeleteFiles).not.toHaveBeenCalled();
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it('非链接型 → 连删都不试（本地上传的原文已落盘，交给用户处置）', async () => {
    const raw = { id: 'raw-src', filename: 'note.md', metadataJson: '{}' };
    expect(await rollbackUnfetchedUrlSource({ ...input, source: raw })).toBe(false);
    expect(mockAtomicDelete).not.toHaveBeenCalled();
    expect(mockDeleteFiles).not.toHaveBeenCalled();
  });

  it('sidecar 已进 git 时补一次删除提交', async () => {
    mockListTracked.mockResolvedValue(['.llm-wiki/sources/general/url-src.json']);
    expect(await rollbackUnfetchedUrlSource(input)).toBe(true);
    expect(mockCommit).toHaveBeenCalledWith(
      expect.stringContaining('Roll back unfetched source'),
      ['.llm-wiki/sources/general/url-src.json'],
    );
  });

  it('落点以 :(literal) 交给 ls-files，文件名里的 glob 字符不被展开', async () => {
    await rollbackUnfetchedUrlSource(input);
    expect(mockListTracked).toHaveBeenCalledWith([
      ':(literal).llm-wiki/sources/general/url-src.json',
      ':(literal).llm-wiki/sources/url-src.json',
    ]);
  });

  it('链接仅清理两类 sidecar，普通文件另含 raw', () => {
    expect(sourceVaultPaths('general', { ...URL_SOURCE, metadataJson: '{}' }))
      .toContain(`raw/general/${URL_SOURCE.filename}`);
    expect(sourceVaultPaths('general', URL_SOURCE)).toEqual([
      '.llm-wiki/sources/general/url-src.json',
      '.llm-wiki/sources/url-src.json',
    ]);
  });
});
