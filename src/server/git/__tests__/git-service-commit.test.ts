/**
 * commitVaultChanges 对从未存在路径的容忍（真实临时 git 仓库）。
 * 见 docs/specs/2026-09-28-vault-commit-missing-paths.md。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let vaultDir: string;
let previousVaultPath: string | undefined;

beforeEach(() => {
  vaultDir = mkdtempSync(join(tmpdir(), 'git-commit-missing-'));
  previousVaultPath = process.env.VAULT_PATH;
  process.env.VAULT_PATH = vaultDir;
  vi.resetModules();
});

afterEach(() => {
  if (previousVaultPath === undefined) delete process.env.VAULT_PATH;
  else process.env.VAULT_PATH = previousVaultPath;
  rmSync(vaultDir, { recursive: true, force: true });
});

async function setup() {
  const git = await import('../git-service');
  await git.ensureVaultRepo();
  mkdirSync(join(vaultDir, 'wiki', 's'), { recursive: true });
  writeFileSync(join(vaultDir, 'wiki', 's', 'old.md'), 'old');
  await git.commitVaultChanges('seed', ['wiki/s']);
  return git;
}

describe('commitVaultChanges', () => {
  it('提交路径混入从未存在的目录时，其余新增与删除照常提交（修复前整次 git add fatal）', async () => {
    const git = await setup();
    rmSync(join(vaultDir, 'wiki', 's'), { recursive: true });
    mkdirSync(join(vaultDir, 'assets', 's'), { recursive: true });
    writeFileSync(join(vaultDir, 'assets', 's', 'new.png'), 'png');
    const before = await git.getVaultHead();

    const after = await git.commitVaultChanges('delete subject', ['wiki/s', 'raw/s', 'assets/s', '.llm-wiki/sources/s']);

    expect(after).not.toBe(before);
    const changed = await git.getVaultGit().raw(['show', '--name-status', '--format=', after]);
    expect(changed).toContain('D\twiki/s/old.md');
    expect(changed).toContain('A\tassets/s/new.png');
    expect((await git.getVaultGit().status()).isClean()).toBe(true);
  });

  it('已删除的非 ASCII / 含引号文件名照常提交删除（ls-files 默认 quotePath 转义不得导致误判）', async () => {
    const git = await setup();
    const names = ['中文页.md', 'q"x.md'];
    for (const name of names) writeFileSync(join(vaultDir, 'wiki', 's', name), 'x');
    await git.commitVaultChanges('seed cjk', names.map((n) => `wiki/s/${n}`));
    for (const name of names) rmSync(join(vaultDir, 'wiki', 's', name));

    const after = await git.commitVaultChanges('delete cjk', [...names.map((n) => `wiki/s/${n}`), 'raw/never']);

    const changed = await git.getVaultGit().raw(['show', '-z', '--name-status', '--format=', after]);
    expect(changed.split('\0')).toEqual(expect.arrayContaining(['wiki/s/中文页.md', 'wiki/s/q"x.md']));
    expect((await git.getVaultGit().status()).isClean()).toBe(true);
  });

  it('已删除目录下只有非 ASCII 文件名时，目录删除照常提交', async () => {
    const git = await setup();
    mkdirSync(join(vaultDir, 'raw', 's'), { recursive: true });
    writeFileSync(join(vaultDir, 'raw', 's', '讲义.md'), 'x');
    await git.commitVaultChanges('seed raw', ['raw/s']);
    rmSync(join(vaultDir, 'raw', 's'), { recursive: true });

    await git.commitVaultChanges('delete raw', ['raw/s', '.llm-wiki/sources/s']);
    expect((await git.getVaultGit().status()).isClean()).toBe(true);
  });

  it('入参带 ./ 前缀的已删除路径照常提交', async () => {
    const git = await setup();
    rmSync(join(vaultDir, 'wiki', 's', 'old.md'));
    await git.commitVaultChanges('delete dotted', ['./wiki/s/old.md']);
    expect((await git.getVaultGit().status()).isClean()).toBe(true);
  });

  it('全部路径都从未存在时不抛错、不产生提交', async () => {
    const git = await setup();
    const before = await git.getVaultHead();
    expect(existsSync(join(vaultDir, 'raw', 'ghost'))).toBe(false);
    await expect(git.commitVaultChanges('noop', ['raw/ghost', '.llm-wiki/sources/ghost'])).resolves.toBe(before);
  });
});
