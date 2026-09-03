import { isRememberablePath } from '@/lib/subject-nav';

interface SubjectLike {
  id: string;
  slug: string;
}

/**
 * 服务端渲染的页面自报它所属的 subject 后，客户端 store 应否跟随。
 * 返回 null 表示与当前一致，无需写入（避免每次渲染抖 cookie）。
 *
 * 「当前 subject」的事实源是实际渲染出来的页面，不是 URL 上的 `?s=`，也不是 store 里
 * 上次持久化的值——后两者都可能与页面不一致（无 `?s=` 的 URL 靠 cookie 兜底，cookie 跟着
 * 最后一次切换走；见 docs/specs/2026-09-03-page-declared-subject.md）。
 */
export function decidePageSubjectSync(input: {
  page: SubjectLike;
  current: { id: string | null; slug: string };
}): SubjectLike | null {
  const { page, current } = input;
  if (page.id === current.id && page.slug === current.slug) return null;
  return { id: page.id, slug: page.slug };
}

/**
 * 该路径可否作为「该 subject 上次打开的页」记账。
 * 在 `isRememberablePath` 基础上排除编辑页：恢复记忆页不应把人送进编辑器。
 */
export function isRememberablePagePath(pathname: string): boolean {
  if (pathname.startsWith('/wiki/edit/')) return false;
  return isRememberablePath(pathname);
}
