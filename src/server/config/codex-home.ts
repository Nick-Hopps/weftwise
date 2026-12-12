import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

export function dedicatedHomePath() {
  return resolve(process.cwd(), 'data', 'codex-home');
}

// 冷启动时目录可能尚不存在。解析最近的现有祖先，也拒绝悬空链接。
function canonical(path: string): string {
  let existing = resolve(path);
  const tail: string[] = [];
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = dirname(existing);
    if (parent === existing) throw new Error('无法解析目录');
    tail.unshift(basename(existing));
    existing = parent;
  }
  const full = join(realpathSync.native(existing), ...tail);
  return process.platform === 'linux' ? full : full.toLowerCase();
}

function contains(parent: string, child: string) {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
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
