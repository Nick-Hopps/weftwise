import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonical, contains } from './private-paths';

export function dedicatedHomePath() {
  return resolve(process.cwd(), 'data', 'codex-home');
}

export function modelOAuthHome() {
  return resolve(process.env.DATABASE_PATH ?? './data/wiki.db') + '.oauth';
}

export function assertCredentialsOutsideVault(vaultPath: string, caller: 'vault' | 'codex' | 'oauth') {
  if (caller !== 'oauth') check(dedicatedHomePath(), vaultPath, caller === 'codex', 'Codex');
  if (caller !== 'codex') check(modelOAuthHome(), vaultPath, caller === 'oauth', 'OAuth');
}

function check(homePath: string, vaultPath: string, creating: boolean, name: string) {
  const home = canonical(homePath);
  const vault = canonical(vaultPath);
  // 未使用专用账号的旧部署可以继续把 data 当 vault。此时禁止新建专用目录。
  if (contains(home, vault) || (contains(vault, home)
    && (creating || lstatSync(homePath, { throwIfNoEntry: false })))) {
    throw new Error(name + ' 专用目录与 vault 重叠，请将两个目录分开');
  }
}
