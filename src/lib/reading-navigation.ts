import type { ReadingList, ReadingRecord, ReadingSummary } from './contracts';
import { parseSearchSnippet } from './search-snippet';
import type { TranslationFunction } from './i18n/translator';
import { withSubjectParam } from './subject-nav';

export function continueReading(items: readonly ReadingSummary[]) {
  return items
    .filter((item) => item.furthest < 100)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 3);
}

/** 保存结果就地更新清单，不把定位信息或正文差异扩散给侧栏。 */
export function updateReadingList(list: ReadingList, record: ReadingRecord): ReadingList {
  const { slug, furthest, hasUpdate, updatedAt } = record;
  const items = list.items.filter((item) => item.slug !== slug);
  const index = items.findIndex((item) => item.updatedAt <= updatedAt);
  items.splice(index === -1 ? items.length : index, 0, { slug, furthest, hasUpdate, updatedAt });
  return { items, continuing: continueReading(items) };
}

export function readingLabel(t: TranslationFunction, progress: ReadingSummary | null) {
  if (!progress) return t('reading.unread');
  if (progress.furthest < 100) return t('reading.percent', { count: progress.furthest });
  return progress.hasUpdate ? t('reading.read') + ' · ' + t('reading.updated') : t('reading.read');
}

export function resumeHref(slug: string, subjectSlug: string) {
  return withSubjectParam('/wiki/' + slug, subjectSlug) + '&resume=1';
}

export function resumeLocation(resume: boolean, record: ReadingRecord | null) {
  return resume && record && record.furthest < 100 ? record.location : null;
}

// 定位词只在本次页面跳转中传递，不写入地址、历史记录或阅读数据。
export const SEARCH_LOCATION_EVENT = 'weftwise:search-location';
let pending: { subjectId: string; slug: string; terms: string[]; expires: number } | undefined;

export function rememberSearch(subjectId: string, slug: string, query: string, snippet: string) {
  const matches = parseSearchSnippet(snippet)
    .filter((s) => s.highlighted)
    .map((s) => s.text);
  pending = {
    subjectId,
    slug,
    terms: Array.from(new Set([query.trim(), ...matches].filter(Boolean))),
    expires: Date.now() + 15_000,
  };
  window.dispatchEvent(new Event(SEARCH_LOCATION_EVENT));
  // 同一篇文章的阅读器可同步接手。再次请求当前路由会替换刚定位的表格、公式等节点。
  return pending === undefined;
}

export function takeSearch(subjectId: string, slug: string) {
  if (pending && Date.now() >= pending.expires) pending = undefined;
  if (!pending || pending.subjectId !== subjectId || pending.slug !== slug) return null;
  const { terms } = pending;
  pending = undefined;
  return terms;
}
