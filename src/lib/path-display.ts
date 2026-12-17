interface PageTitleEntry {
  slug: string;
  title: string;
}

function safeDecodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function displayTitleForSlug(slug: string, pages?: PageTitleEntry[]): string {
  const decodedSlug = safeDecodePathSegment(slug);
  return (
    pages?.find((page) => page.slug === slug || page.slug === decodedSlug)?.title ?? decodedSlug
  );
}

/** 同一批可见结果只有在同主题重名时才补路径。路由仍然使用原 slug。 */
export function distinguishPageTitles<T extends PageTitleEntry & { subjectId: string }>(pages: T[]) {
  const key = (page: T) => JSON.stringify([page.subjectId, page.title]);
  const counts = new Map<string, number>();
  for (const page of pages) counts.set(key(page), (counts.get(key(page)) ?? 0) + 1);
  return pages.map((page) =>
    (counts.get(key(page)) ?? 0) > 1 ? { ...page, title: page.title + ' · ' + page.slug } : page,
  );
}
