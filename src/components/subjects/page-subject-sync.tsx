'use client';

import { useEffect } from 'react';
import { useUIStore } from '@/stores/ui-store';
import { decidePageSubjectSync, isRememberablePagePath } from '@/lib/subject-follow';

interface PageSubjectSyncProps {
  /** 服务端实际渲染本页所用的 subject——客户端「当前 subject」的事实源。*/
  subject: { id: string; slug: string };
}

/**
 * 无 UI。由知道自己属于哪个 subject 的服务端页面（阅读页、来源页）渲染：
 * 1. store / cookie 跟随页面自报的 subject（与当前一致时不写，避免抖 cookie）；
 * 2. 以页面自报的 subject 为 key 记下「该 subject 上次打开的页」。
 *
 * 记账放在**到达时**而非切换离开时：离开时只能拿 store 里的 subject 记账，一旦 store 与
 * 页面不一致（无 `?s=` 的 URL 被 cookie 判到别的 subject），就会把 A 的页记到 B 名下，
 * 之后恢复记忆页拼出 `/wiki/<A 的页>?s=B` 落到「位于另一个主题」提示页。
 * 见 docs/specs/2026-09-03-page-declared-subject.md。
 */
export function PageSubjectSync({ subject }: PageSubjectSyncProps) {
  const currentId = useUIStore((s) => s.currentSubjectId);
  const currentSlug = useUIStore((s) => s.currentSubjectSlug);
  const setCurrentSubject = useUIStore((s) => s.setCurrentSubject);
  const rememberPage = useUIStore((s) => s.rememberPage);

  const pageId = subject.id;
  const pageSlug = subject.slug;

  useEffect(() => {
    const target = decidePageSubjectSync({
      page: { id: pageId, slug: pageSlug },
      current: { id: currentId, slug: currentSlug },
    });
    if (target) setCurrentSubject(target);

    const pathname = window.location.pathname;
    if (isRememberablePagePath(pathname)) rememberPage(pageId, pathname);
  }, [pageId, pageSlug, currentId, currentSlug, setCurrentSubject, rememberPage]);

  return null;
}
