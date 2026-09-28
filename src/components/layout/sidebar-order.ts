/**
 * 侧边栏分组排序（纯函数）。`/api/pages` 已按主题学习路线排好顺序，这里只分组、不重排：
 * 组内保持输入顺序，组间按「组内首篇在输入中的位置」排序。
 */
export function groupPagesInOrder<T>(pages: readonly T[], keyFor: (page: T) => string): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const page of pages) {
    const key = keyFor(page);
    const bucket = groups.get(key);
    if (bucket) bucket.push(page);
    else groups.set(key, [page]);
  }
  // Map 按首次插入顺序迭代，即组内首篇的位置
  return [...groups.entries()];
}
