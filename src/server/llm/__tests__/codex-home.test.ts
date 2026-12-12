import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as env from '../../config/env';
import { clientEnv } from '../cli-process';
import { ensureVaultRepo } from '../../git/git-service';

let root: string;
let vault: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ww-auth-path-'));
  vault = join(root, 'data', 'vault');
  vi.spyOn(process, 'cwd').mockReturnValue(root);
  vi.spyOn(env, 'getConfig').mockImplementation(() => ({vaultPath:vault, databasePath:join(root,'test.db')}));
  vi.stubEnv('CODEX_HOME',join(root,'terminal'));
  vi.stubEnv('GIT_CONFIG_GLOBAL','/dev/null');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root,{recursive:true,force:true});
});

it.each(['data','data/codex-home','data/codex-home/wiki'])('授权前拒绝与未创建的 vault 重叠 %s', suffix => {
  vault = join(root,suffix);
  expect(() => clientEnv('codex-cli','weftwise')).toThrow(/vault/);
  expect(existsSync(join(root,'data','codex-home'))).toBe(false);
  expect(clientEnv('codex-cli').CODEX_HOME).toBe(join(root,'terminal'));
});
it('先有专用凭据，后将 vault 改为父路径，拒绝初始化 git', async () => {
  const home = clientEnv('codex-cli','weftwise').CODEX_HOME!;
  writeFileSync(join(home,'auth.json'),'synthetic marker');
  vault = join(root,'data');
  await expect(ensureVaultRepo()).rejects.toThrow(/vault/);
  expect(existsSync(join(vault,'.git'))).toBe(false);
});
it('vault 通过符号链接指向专用目录的父路径时也要拒绝', () => {
  mkdirSync(join(root,'data'));
  vault = join(root,'alias');
  symlinkSync(join(root,'data'),vault,'dir');
  expect(() => clientEnv('codex-cli','weftwise')).toThrow(/vault/);
});
it('已有的自定义 vault 在没有专用目录时可继续使用，普通同前缀路径不误判', async () => {
  vault = join(root,'data');
  await ensureVaultRepo();
  expect(existsSync(join(vault,'.git'))).toBe(true);
  vault = join(root,'data','codex-home-other');
  expect(clientEnv('codex-cli','weftwise').CODEX_HOME).toBe(join(root,'data','codex-home'));
});
