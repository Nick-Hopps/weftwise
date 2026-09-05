/**
 * DELETE /api/sources/[id] 的真实 git 集成测试。
 *
 * `route.test.ts` 把 commitVaultChanges 打了桩，因而看不见真实 `git add` 的行为：
 * git 对**任一未匹配的 pathspec** 会整体 fatal。URL 型 source 从不写
 * `raw/<subject>/<filename>`，legacy 平铺 sidecar 也早已不存在——两条路径都未跟踪，
 * 于是删除会在 DB 行已删之后于 git 步抛错（500），用户必须再点一次才靠 404 收场。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { NextRequest } from 'next/server';
import simpleGit from 'simple-git';

const mockResolve = vi.fn();
const mockGetSource = vi.fn();
const mockListUnreferenced = vi.fn();
const mockDeleteSource = vi.fn();

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (...a: unknown[]) => mockResolve(...a),
}));
vi.mock('@/server/db/repos/sources-repo', () => ({
  getSource: (...a: unknown[]) => mockGetSource(...a),
  listUnreferencedSources: (...a: unknown[]) => mockListUnreferenced(...a),
  deleteSource: (...a: unknown[]) => mockDeleteSource(...a),
}));
vi.mock('@/server/db/repos/jobs-repo', () => ({
  findLatestIngestJobForSource: () => null,
}));

const SUBJECT = { id: 's1', slug: 'general' };

let vaultDir: string;
let previousVaultPath: string | undefined;

/** 造一个已初始化 + 已提交的临时 vault。 */
async function initVault(): Promise<void> {
  vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sources-delete-vault-'));
  const git = simpleGit({ baseDir: vaultDir });
  await git.init();
  await git.addConfig('user.name', 'Test', false, 'local');
  await git.addConfig('user.email', 'test@local', false, 'local');
  fs.mkdirSync(path.join(vaultDir, '.llm-wiki'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, '.llm-wiki', 'README.md'), 'vault\n');
  await git.add('.');
  await git.commit('init');
}

function writeSidecar(sourceId: string): string {
  const dir = path.join(vaultDir, '.llm-wiki', 'sources', SUBJECT.slug);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sourceId}.json`);
  fs.writeFileSync(file, JSON.stringify({ id: sourceId }), 'utf-8');
  return file;
}

async function commitAll(message: string): Promise<void> {
  const git = simpleGit({ baseDir: vaultDir });
  await git.add('.');
  await git.commit(message);
}

async function call(id: string) {
  const { DELETE } = await import('../route');
  const req = new NextRequest(`http://localhost/api/sources/${id}`, { method: 'DELETE' });
  return DELETE(req, { params: Promise.resolve({ id }) });
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.resetModules();
  await initVault();
  previousVaultPath = process.env.VAULT_PATH;
  process.env.VAULT_PATH = vaultDir;
  mockResolve.mockReturnValue({ subject: SUBJECT, error: null });
});

afterEach(() => {
  if (previousVaultPath === undefined) delete process.env.VAULT_PATH;
  else process.env.VAULT_PATH = previousVaultPath;
  fs.rmSync(vaultDir, { recursive: true, force: true });
});

describe('DELETE /api/sources/[id] —— 真实 git 提交', () => {
  it('URL 型孤立来源（无 raw 文件）一次删除即成功', async () => {
    const source = {
      id: 'url-src',
      subjectId: SUBJECT.id,
      filename: 'web-example.com-a-1234abcd.html',
      contentHash: 'h',
      parsedAt: null,
      metadataJson: JSON.stringify({ kind: 'url', originUrl: 'https://example.com/a' }),
    };
    mockGetSource.mockReturnValue(source);
    mockListUnreferenced.mockReturnValue([source]);
    const sidecar = writeSidecar(source.id);
    await commitAll('add url sidecar');

    const res = await call(source.id);

    expect(res.status).toBe(200);
    expect((await res.json()).deleted).toBe(true);
    expect(mockDeleteSource).toHaveBeenCalledWith(source.id);
    expect(fs.existsSync(sidecar)).toBe(false);
    const git = simpleGit({ baseDir: vaultDir });
    expect((await git.status()).isClean()).toBe(true);
    expect((await git.log({ maxCount: 1 })).latest?.message)
      .toContain(`Delete orphan source ${source.filename}`);
  });

  it('raw 型孤立来源：raw 文件与 sidecar 一并进同一 commit', async () => {
    const source = {
      id: 'raw-src',
      subjectId: SUBJECT.id,
      filename: 'note.md',
      contentHash: 'h',
      parsedAt: null,
      metadataJson: '{}',
    };
    mockGetSource.mockReturnValue(source);
    mockListUnreferenced.mockReturnValue([source]);
    const rawDir = path.join(vaultDir, 'raw', SUBJECT.slug);
    fs.mkdirSync(rawDir, { recursive: true });
    const rawFile = path.join(rawDir, source.filename);
    fs.writeFileSync(rawFile, '# note\n', 'utf-8');
    const sidecar = writeSidecar(source.id);
    await commitAll('add raw source');

    const res = await call(source.id);

    expect(res.status).toBe(200);
    expect(fs.existsSync(rawFile)).toBe(false);
    expect(fs.existsSync(sidecar)).toBe(false);
    const git = simpleGit({ baseDir: vaultDir });
    expect((await git.status()).isClean()).toBe(true);
  });

  it('vault 里已无任何可提交路径时不报错（幂等收尾）', async () => {
    const source = {
      id: 'ghost-src',
      subjectId: SUBJECT.id,
      filename: 'web-example.com-b-5678efgh.html',
      contentHash: 'h',
      parsedAt: null,
      metadataJson: JSON.stringify({ kind: 'url' }),
    };
    mockGetSource.mockReturnValue(source);
    mockListUnreferenced.mockReturnValue([source]);

    const res = await call(source.id);

    expect(res.status).toBe(200);
    expect(mockDeleteSource).toHaveBeenCalledWith(source.id);
  });
});
