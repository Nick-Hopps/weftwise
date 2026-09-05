import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockListUnreferenced = vi.hoisted(() => vi.fn());
const mockDeleteSource = vi.hoisted(() => vi.fn());
const mockDeleteFiles = vi.hoisted(() => vi.fn());
const mockListTracked = vi.hoisted(() => vi.fn());
const mockCommit = vi.hoisted(() => vi.fn());
const mockRelease = vi.hoisted(() => vi.fn());

vi.mock('../../db/repos/sources-repo', () => ({
  listUnreferencedSources: (...a: unknown[]) => mockListUnreferenced(...a),
  deleteSource: (...a: unknown[]) => mockDeleteSource(...a),
}));
vi.mock('../source-store', () => ({
  deleteRawSourceFiles: (...a: unknown[]) => mockDeleteFiles(...a),
}));
vi.mock('../../git/git-service', () => ({
  listTrackedVaultFiles: (...a: unknown[]) => mockListTracked(...a),
  commitVaultChanges: (...a: unknown[]) => mockCommit(...a),
}));
vi.mock('../../wiki/vault-mutex', () => ({
  acquireVaultLock: async () => mockRelease,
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
  mockListUnreferenced.mockReturnValue([URL_SOURCE]);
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
  it('链接型 + 零引用 → 删文件与 source 行，未跟踪时不提交', async () => {
    expect(await rollbackUnfetchedUrlSource({ subject: SUBJECT, source: URL_SOURCE }))
      .toBe(true);
    expect(mockDeleteFiles).toHaveBeenCalledWith('general', URL_SOURCE.filename, 'url-src');
    expect(mockDeleteSource).toHaveBeenCalledWith('url-src');
    expect(mockCommit).not.toHaveBeenCalled();
    expect(mockRelease).toHaveBeenCalled();
  });

  it('已被页面引用 → 不删（同 URL 会复用既有行，此前成功摄入的不能被这次失败抹掉）', async () => {
    mockListUnreferenced.mockReturnValue([]);
    expect(await rollbackUnfetchedUrlSource({ subject: SUBJECT, source: URL_SOURCE }))
      .toBe(false);
    expect(mockDeleteSource).not.toHaveBeenCalled();
    expect(mockDeleteFiles).not.toHaveBeenCalled();
  });

  it('非链接型 → 不删（本地上传的原文已落盘，交给用户处置）', async () => {
    const raw = { id: 'raw-src', filename: 'note.md', metadataJson: '{}' };
    mockListUnreferenced.mockReturnValue([raw]);
    expect(await rollbackUnfetchedUrlSource({ subject: SUBJECT, source: raw })).toBe(false);
    expect(mockDeleteSource).not.toHaveBeenCalled();
  });

  it('sidecar 已进 git 时补一次删除提交', async () => {
    mockListTracked.mockResolvedValue(['.llm-wiki/sources/general/url-src.json']);
    expect(await rollbackUnfetchedUrlSource({ subject: SUBJECT, source: URL_SOURCE }))
      .toBe(true);
    expect(mockCommit).toHaveBeenCalledWith(
      expect.stringContaining('Roll back unfetched source'),
      ['.llm-wiki/sources/general/url-src.json'],
    );
  });

  it('落点清单三处：raw / subject sidecar / legacy 平铺 sidecar', () => {
    expect(sourceVaultPaths('general', URL_SOURCE)).toEqual([
      `raw/general/${URL_SOURCE.filename}`,
      '.llm-wiki/sources/general/url-src.json',
      '.llm-wiki/sources/url-src.json',
    ]);
  });
});
