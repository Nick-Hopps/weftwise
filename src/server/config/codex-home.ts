import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonical, contains } from './private-paths';

export function dedicatedHomePath() {
  return resolve(process.cwd(), 'data', 'codex-home');
}

export function assertCodexOutsideVault(vaultPath: string, caller: 'vault' | 'codex') {
  const homePath = dedicatedHomePath();
  const home = canonical(homePath);
  const vault = canonical(vaultPath);
  // 未使用专用账号的旧部署可以继续把 data 当 vault。此时禁止新建专用目录。
  if (contains(home, vault) || (contains(vault, home)
    && (caller === 'codex' || lstatSync(homePath, { throwIfNoEntry: false })))) {
    throw new Error('Codex 专用目录与 vault 重叠，请将两个目录分开');
  }
}
