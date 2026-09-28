/**
 * 按学习路线清单排列页面（纯函数）。
 * 清单是软顺序：不在清单的页按标题追加末尾，失效 slug 忽略，输出与输入集合恒等。
 */
export function sortByReadingPath<T extends { slug: string; title: string }>(
  pages: readonly T[],
  order: readonly string[],
): T[] {
  const position = new Map<string, number>();
  order.forEach((slug, i) => {
    if (!position.has(slug)) position.set(slug, i);
  });

  const listed: T[] = [];
  const unlisted: T[] = [];
  for (const page of pages) {
    (position.has(page.slug) ? listed : unlisted).push(page);
  }

  listed.sort((a, b) => position.get(a.slug)! - position.get(b.slug)!);
  unlisted.sort((a, b) => {
    const t = a.title.localeCompare(b.title);
    return t !== 0 ? t : a.slug.localeCompare(b.slug);
  });
  return [...listed, ...unlisted];
}
