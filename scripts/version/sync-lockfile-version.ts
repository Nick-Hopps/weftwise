// 把 package-lock.json 顶部的 version 与根包 packages[""].version 同步到给定版本（纯函数）。
// post-commit 版本自增只改 package.json 时，lockfile 会一直落后，下次 npm install 才被动改写，
// 留下一处与当次工作无关的未提交改动。
// 序列化与 npm 一致（两空格缩进 + 末尾换行），依赖条目不动。

/** 返回同步后的文本；已一致或无法解析时返回 null（调用方据此不写盘）。 */
export function syncLockfileVersion(lockText: string, version: string): string | null {
  let lock: { version?: unknown; packages?: Record<string, { version?: unknown }> };
  try {
    lock = JSON.parse(lockText);
  } catch {
    return null;
  }
  if (!lock || typeof lock !== 'object') return null;

  const root = lock.packages?.[''];
  const topStale = lock.version !== version;
  const rootStale = root !== undefined && root.version !== version;
  if (!topStale && !rootStale) return null;

  lock.version = version;
  if (root) root.version = version;
  return `${JSON.stringify(lock, null, 2)}\n`;
}
