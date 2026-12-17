import type { UserMessageReference, SelectionAnchorInput } from '@/lib/contracts';
import { truncateForContext } from './selection-text';

export const MAX_USER_MESSAGE_REFERENCES = 40;

export interface UserMessageReferenceSource {
  section: string | null;
  text: string;
  page?: { slug: string; title: string };
  source?: { id: string; title: string };
}

export interface ChatPassage extends UserMessageReferenceSource {
  id: string;
  selection?: SelectionAnchorInput;
}

/** 页面与文件身份在选取时绑定。兼容只提供当前页面信息的调用方。 */
export function buildUserMessageReferences(
  sources: UserMessageReferenceSource[],
  context: { pageSlug?: string; pageTitle?: string; subjectSlug: string },
): UserMessageReference[] {
  const result: UserMessageReference[] = [];
  for (const item of sources) {
    const excerpt = truncateForContext(item.text.trim());
    if (!excerpt) continue;
    const base = {
      subjectSlug: context.subjectSlug,
      section: item.section?.trim().slice(0, 500) || null,
      excerpt,
    };
    if (item.source) {
      result.push({ sourceId: item.source.id, sourceTitle: item.source.title, ...base });
    } else {
      const pageSlug = item.page?.slug ?? context.pageSlug;
      if (pageSlug) result.push({ pageSlug, pageTitle: item.page?.title ?? context.pageTitle, ...base });
    }
    if (result.length === MAX_USER_MESSAGE_REFERENCES) break;
  }
  return result;
}
