import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

// 冷启动时目录可能尚不存在。解析最近的现有祖先，也拒绝悬空链接。
export function canonical(path: string): string {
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

export function contains(parent: string, child: string) {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

export function modelKeyPath() {
  return join(dirname(resolve(process.env.DATABASE_PATH ?? './data/wiki.db')), '.model-api-key');
}

/** 旧部署可能将 data 当作 vault。仅在使用或已有模型密钥时检查。 */
export function assertModelKeyOutsideVault(vaultPath: string, caller: 'vault' | 'models') {
  const file = modelKeyPath();
  if (caller === 'vault' && !lstatSync(file, { throwIfNoEntry: false })) return;
  if (contains(canonical(vaultPath), canonical(file))) {
    throw new Error('模型密钥文件不能位于 vault 内');
  }
}
