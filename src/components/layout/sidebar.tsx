'use client';

import { MotionDisclosure } from '@/components/ui/motion-disclosure';
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  Bookmark,
  ChevronDown,
  Compass,
  Layers,
  X,
  FileText,
  FileType2,
  Hash,
  History,
  Keyboard,
  Pin,
  SquarePlus,
  Search,
  Tags,
  Files,
  Settings2,
} from 'lucide-react';
import { useSourceDirectory } from '@/hooks/use-source-directory';
import { usePageDirectory } from '@/hooks/use-page-directory';
import { useListNavigation } from '@/hooks/use-list-navigation';
import { withSubjectParam } from '@/lib/subject-nav';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { IconButton } from '@/components/ui/icon-button';
import { SectionLabel } from '@/components/ui/panel';
import { Kbd } from '@/components/ui/kbd';
import { summarizeTags } from '@/lib/tags';
import { SidebarArticle } from './sidebar-article';
import { useReadingList } from '@/hooks/use-reading-list';
import type { WikiPage as PageItem } from '@/lib/contracts';
import { SubjectSwitcher } from './subject-switcher';
import { useUIStore } from '@/stores/ui-store';
import { cn } from '@/lib/cn';
import { Tag } from '@/components/ui/tag';
import { wikiSlugFromPath } from '@/lib/route-params';
import { WeftwiseMark } from '@/components/shared/weftwise-mark';
import { useLintSummary } from '@/hooks/use-lint-summary';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { useI18n } from '@/components/i18n-provider';
import { groupPagesInOrder } from './sidebar-order';

const UNCATEGORIZED_GROUP = '__uncategorized__';

function isMetaPage(page: PageItem): boolean {
  return (page.tags ?? []).includes('meta');
}

function sortMetaPages(pages: PageItem[]): PageItem[] {
  return [...pages].sort((a, b) => {
    const aIsIndex = /(^|\/)index$/.test(a.slug);
    const bIsIndex = /(^|\/)index$/.test(b.slug);
    if (aIsIndex !== bIsIndex) return aIsIndex ? -1 : 1;
    const aIsLog = /(^|\/)log$/.test(a.slug);
    const bIsLog = /(^|\/)log$/.test(b.slug);
    if (aIsLog !== bIsLog) return aIsLog ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

function groupKeyFor(page: PageItem): string {
  const path = page.path ?? '';
  if (path.includes('/')) return path.split('/')[0];
  const slug = page.slug ?? '';
  if (slug.includes('/')) return slug.split('/')[0];
  return UNCATEGORIZED_GROUP;
}

function formatGroupName(raw: string): string {
  return raw.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** 保留全部链接与 Tab 顺序，只跳过远处行的排版。占位高度与 h-11 同步。 */
function articleRows(rows: React.ReactElement[], mobile: boolean) {
  const size = 24;
  if (!mobile || rows.length <= size) return rows;
  const batches = [];
  for (let i = 0; i < rows.length; i += size) {
    const batch = rows.slice(i, i + size);
    batches.push(
      <div key={i} className="article-batch" style={{ containIntrinsicBlockSize: 'auto ' + batch.length * 2.75 + 'rem' }}>
        {batch}
      </div>,
    );
  }
  return batches;
}

/** 桌面由 Shell 持有，临时隐藏侧栏不会重置展开状态。手机抽屉每次重新初始化。 */
export function useSidebarSections(mobile = false) {
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [sections, setSections] = useState({ sources: mobile, tags: false });
  return useMemo(() => ({ collapsedGroups, setCollapsedGroups, sections, setSections }), [collapsedGroups, sections]);
}

interface SidebarProps {
  onNavigate?: () => void;
  active?: boolean;
  state: ReturnType<typeof useSidebarSections>;
}

export function MobileSidebar({ onNavigate }: { onNavigate: () => void }) {
  const state = useSidebarSections(true);
  return <Sidebar state={state} onNavigate={onNavigate} />;
}

export const Sidebar = memo(function Sidebar({ onNavigate, active = true, state }: SidebarProps) {
  const { t } = useI18n();
  const { key } = useShortcuts();
  const pathname = usePathname();
  const { collapsedGroups, setCollapsedGroups, sections, setSections } = state;
  const mobile = !!onNavigate;
  const openArticle = useListNavigation(onNavigate);
  const openSearch = useUIStore((s) => s.toggleCommandPalette);
  const openSettingsDialog = useUIStore((s) => s.openSettingsDialog);
  const { id: subjectId, slug: subjectSlug } = useCurrentSubject();
  const home = withSubjectParam('/', subjectSlug);

  const { data: lintSummary } = useLintSummary(false);
  const criticalCount = lintSummary?.bySeverity.critical ?? 0;

  const directory = usePageDirectory(active);
  const { data: allPages = [], isLoading } = directory;

  const reading = useReadingList(subjectId, active && allPages.length > 0);
  const progress = useMemo(() => reading.data?.items &&
    new Map(reading.data.items.map(item => [item.slug, item])), [reading.data]);

  const { data: sources = [] } = useSourceDirectory();

  // `/api/pages` 已按主题学习路线排序，这里保持服务端顺序，不按标题重排
  const visiblePages = useMemo(() => allPages.filter((p) => !isMetaPage(p)), [allPages]);

  const metaPages = useMemo(
    () => sortMetaPages(allPages.filter(isMetaPage)),
    [allPages],
  );

  const groups = useMemo(() => groupPagesInOrder(visiblePages, groupKeyFor), [visiblePages]);

  const tags = useMemo(() => mobile ? [] : summarizeTags(allPages), [allPages, mobile]);
  const totalAll = visiblePages.length;
  const currentSlug = wikiSlugFromPath(pathname);
  const pageList = useRef<HTMLDivElement>(null);
  const aligned = useRef<{
    subjectId: string | null;
    slug: string;
    scroller: HTMLElement;
    top: number;
    height: number;
    manual: boolean;
  } | null>(null);
  const sourceCount = mobile ? sources.length : 0;
  // 目录缓存仍可用时，重试提示会移动文章行，却不会改变滚动容器的尺寸。
  const pageRetry = mobile && directory.isError;
  const progressRetry = mobile && reading.isError;
  useLayoutEffect(() => {
    const list = pageList.current;
    const link = list?.querySelector('[aria-current="page"]');
    if (!active || !currentSlug || !list || !link) {
      aligned.current = null;
      return;
    }
    if (!mobile) {
      link.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
      return;
    }
    // WebKit 在抽屉入场时可能忽略屏外链接的 scrollIntoView。
    // 只调整本地滚动区。来源晚到时补齐位置，用户已经滚动则不打断。
    const sidebar = list.closest('aside');
    // 旋转后滚动区可能换成整栏，浏览器也会把末尾位置限制到新的上限。
    // 目录刷新可能跨过分批边界，链接节点会重建，文章身份仍然相同。
    const previous = () => {
      const prev = aligned.current;
      return prev?.subjectId === subjectId && prev.slug === currentSlug ? prev : null;
    };
    const rememberScroll = () => {
      const prev = previous();
      if (!prev || prev.manual) return;
      const { scroller, top, height } = prev;
      if (scroller.scrollTop === top || scroller.clientHeight !== height) return;
      // 列表变短时视口高度不变，但旧位置可能已超出上限。scrollHeight 取整，scrollTop 可含小数。
      const limit = Math.max(0, scroller.scrollHeight - height);
      if (top > limit && Math.abs(scroller.scrollTop - limit) <= 1) return;
      prev.manual = true;
    };
    const align = () => {
      const scroller = sidebar && getComputedStyle(sidebar).overflowY === 'auto' ? sidebar : list;
      if (aligned.current?.scroller === scroller) rememberScroll();
      if (previous()?.manual) return;
      const bounds = scroller.getBoundingClientRect();
      const row = link.getBoundingClientRect();
      if (row.top < bounds.top) scroller.scrollTop += Math.floor(row.top - bounds.top);
      else if (row.bottom > bounds.bottom) scroller.scrollTop += Math.ceil(row.bottom - bounds.bottom);
      aligned.current = { subjectId, slug: currentSlug, scroller, top: scroller.scrollTop, height: scroller.clientHeight, manual: false };
    };
    align();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(align);
    observer.observe(list);
    if (sidebar) observer.observe(sidebar);
    list.addEventListener('scroll', rememberScroll);
    sidebar?.addEventListener('scroll', rememberScroll);
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', rememberScroll);
      sidebar?.removeEventListener('scroll', rememberScroll);
    };
  }, [active, currentSlug, subjectId, allPages, mobile, sourceCount, pageRetry, progressRetry]);
  const isActive = (slug: string) => currentSlug === slug;
  const navItem = (href: string, Icon: typeof Compass, name: string, count = 0) => {
    const footer = href === '/health' || href === '/history';
    const compact = !mobile && footer;
    const active = href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(href + '/');
    return (
      <Link href={href === '/' ? home : href} onClick={onNavigate} aria-current={active ? 'page' : undefined}
        aria-label={compact ? name : undefined}
        data-tip={compact ? name : undefined}
        title={compact ? undefined : href === '/ingest' ? name + ' · ' + key('ingest').display : undefined}
        aria-keyshortcuts={href === '/ingest' ? key('ingest').aria : undefined}
        className={cn('flex items-center rounded-md text-sm font-medium transition-colors focus-ring',
          compact ? 'tip tip-tl relative h-9 w-9 justify-center'
            : footer ? 'relative min-h-14 min-w-0 flex-col justify-center gap-1 text-xs'
            : 'min-h-11 min-w-0 gap-2 px-2 lg:min-h-9 lg:gap-2.5 lg:px-3 lg:text-base',
          active ? 'bg-accent-subtle font-semibold text-accent-strong' : 'text-foreground-secondary hover:bg-subtle hover:text-foreground')}>
        <Icon className="h-[17px] w-[17px] shrink-0" aria-hidden />
        <span className={compact ? 'sr-only' : footer ? 'max-w-full truncate' : 'min-w-0 flex-1 truncate'}>{name}</span>
        {count > 0 && <Tag className={cn('absolute px-1 text-[10px]', compact ? '-right-1 -top-1' : 'right-1 top-0')} tone="danger">{count}</Tag>}
      </Link>
    );
  };
  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const sectionToggle = (key: 'tags' | 'sources', Icon: typeof Tags, label: string, count: number) => (
    <button type="button" aria-expanded={sections[key]}
      onClick={() => setSections((current) => ({ ...current, [key]: !current[key] }))}
      className={cn('flex h-11 w-full items-center gap-2.5 rounded-md px-2 text-sm font-medium text-foreground-secondary transition-colors hover:bg-subtle focus-ring lg:h-9',
        pathname.startsWith('/' + key) && 'bg-accent-subtle text-accent-strong')}>
      <Icon className="h-4 w-4" aria-hidden />
      {label}
      <span className="ml-auto text-xs tabular-nums text-foreground-tertiary">{count}</span>
      <ChevronDown aria-hidden className={cn('h-3.5 w-3.5 transition-transform', !sections[key] && '-rotate-90')} />
    </button>
  );

  return (
    <aside className="workspace-sidebar flex h-full w-full flex-col overflow-hidden border-r border-border-subtle bg-canvas lg:bg-[rgb(var(--color-bg-sidebar))]" aria-label={t('nav.wikiNavigation')}>
      {onNavigate && (
        <div className="flex h-header shrink-0 items-center justify-between border-b border-border-subtle px-4">
          <Link href={home} onClick={onNavigate} data-initial-focus className="inline-flex min-h-11 items-center gap-2 font-display text-lg font-bold focus-ring">
            <WeftwiseMark size={32} />weftwise
          </Link>
          <IconButton className="h-11 w-11" onClick={onNavigate} aria-label={t('common.close')}><X /></IconButton>
        </div>
      )}
      {!mobile && (
        <div className="flex h-16 shrink-0 items-center px-3">
          {active && <SubjectSwitcher branded />}
        </div>
      )}
      <nav aria-label={t('nav.tools')} className="grid shrink-0 grid-cols-2 gap-1 border-b border-border px-3 py-2 lg:block lg:space-y-0.5 lg:pb-3.5 lg:pt-1.5">
        {!mobile && active && (
          <button type="button" onClick={openSearch} aria-label={t('nav.openSearch', { keys: key('search').display })} aria-keyshortcuts={key('search').aria}
            aria-describedby="search-default-scope" title={t('search.all')}
            className="mb-3 flex h-9 w-full items-center gap-2.5 rounded-[9px] border border-border bg-elevated px-3 text-sm text-foreground-tertiary shadow-xs transition-colors hover:border-border-strong focus-ring">
            <Search className="h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-left">{t('nav.searchPrompt')}</span>
            <span id="search-default-scope" className="sr-only">{t('search.all')}</span>
            <Kbd className="shrink-0 border-none bg-transparent p-0">{key('search').display}</Kbd>
          </button>
        )}
        {navItem('/', Compass, t('nav.explore'))}
        {mobile && navItem('/subjects', Layers, t('subjects.label'))}
        {navItem('/ingest', SquarePlus, t('nav.newIngest'))}
        {mobile && navItem('/tags', Hash, t('nav.tags'))}
      </nav>

      <div ref={pageList} className="workspace-sidebar-pages min-h-0 flex-1 overflow-y-auto overscroll-contain py-3 lg:px-1">
        {metaPages.length > 0 && (
          <div className="px-2 mb-3">
            <SectionLabel className="px-2 py-1 flex items-center gap-1.5">
              <Pin className="h-3 w-3" />
              {t('nav.meta')}
            </SectionLabel>
            <nav aria-label={t('nav.metaPages')}>
              {metaPages.map((page) => (
                <Link
                  key={page.slug}
                  aria-current={isActive(page.slug) ? 'page' : undefined}
                  title={page.title}
                  href={withSubjectParam('/wiki/' + page.slug, subjectSlug)}
                  onClick={onNavigate}
                  className={cn(
                    'relative flex h-11 items-center gap-2.5 lg:h-[33px] rounded-md px-2 text-sm transition-colors focus-ring',
                    isActive(page.slug)
                      ? 'bg-accent-subtle font-semibold text-accent-strong'
                      : 'text-foreground-secondary hover:bg-subtle hover:text-foreground',
                  )}
                >
                  {isActive(page.slug)
                    ? <Bookmark className="h-4 w-3.5 shrink-0 fill-accent text-accent" aria-hidden />
                    : <FileText className="h-3.5 w-3.5 shrink-0 text-foreground-tertiary" aria-hidden />}
                  <span className="truncate">{page.title}</span>
                </Link>
              ))}
            </nav>
          </div>
        )}

        {directory.isError && (
          <button type="button" onClick={() => void directory.refetch()} className="focus-ring min-h-11 w-full text-sm text-link">
            {t('common.retry')}
          </button>
        )}
        {isLoading ? (
          <div className="px-3 py-3 space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-4 rounded bg-subtle animate-pulse" />
            ))}
          </div>
        ) : totalAll === 0 ? (
          !directory.isError && <p className="px-4 py-6 text-xs text-foreground-tertiary italic text-center">
            {t('nav.noPages')}
          </p>
        ) : (
          <div className="px-2 space-y-2">
            {reading.isError && (
              <button className="min-h-11 w-full rounded px-2 py-1 text-left text-xs text-link focus-ring lg:min-h-0"
                type="button" onClick={() => void reading.refetch()}>
                {t('reading.retryList')}
              </button>
            )}
            {groups.map(([groupKey, items]) => {
              const read = progress && items.filter(page => progress.get(page.slug)?.furthest === 100).length;
              const collapsed = collapsedGroups[groupKey] === true;
              const groupName = groupKey === UNCATEGORIZED_GROUP || groupKey === 'wiki'
                ? t('nav.pages')
                : formatGroupName(groupKey);
              return (
                <div key={groupKey}>
                  <button
                    type="button"
                    onClick={() => toggleGroup(groupKey)}
                    aria-expanded={!collapsed}
                    className="w-full flex items-center justify-between px-2 h-11 lg:h-8 rounded-md text-xs font-semibold text-foreground-tertiary hover:text-foreground hover:bg-subtle transition-colors focus-ring"
                  >
                    <span className="flex items-center gap-1.5 uppercase tracking-normal">
                      <ChevronDown
                        className={cn('h-3 w-3 transition-transform', collapsed && '-rotate-90')}
                      />
                      {groupName}
                    </span>
                    <span className="tabular-nums text-xs font-normal normal-case tracking-normal"
                      title={read === undefined ? undefined : t('reading.completed', { count: read, total: items.length })}>
                      {read === undefined ? items.length : read + '/' + items.length}
                    </span>
                  </button>
                  <MotionDisclosure open={!collapsed}>
                    <nav aria-label={t('nav.groupPages', { group: groupName })} className="workspace-branches relative mt-0.5">
                      {articleRows(items.map((page) => (
                        <SidebarArticle
                          key={page.slug}
                          page={page}
                          subjectSlug={subjectSlug}
                          current={isActive(page.slug)}
                          progress={progress ? progress.get(page.slug) ?? null : undefined}
                          onNavigate={mobile ? openArticle : undefined}
                        />
                      )), mobile)}
                    </nav>
                  </MotionDisclosure>
                </div>
              );
            })}
          </div>
        )}

      </div>
      <div className={cn("workspace-aux max-h-[24%] shrink-0 overflow-y-auto overscroll-contain border-t border-border px-3 py-1 lg:max-h-[36%] lg:py-2", mobile && sources.length === 0 && "hidden")}>
        {(!mobile || sources.length > 0) && (
          <>
            {sectionToggle('sources', Files, t('nav.sources'), sources.length)}
            <MotionDisclosure open={sections.sources}>
              <Link
                href={withSubjectParam('/sources', subjectSlug)}
                aria-current={pathname === '/sources' ? 'page' : undefined}
                onClick={onNavigate}
                className="flex min-h-11 items-center rounded-md py-2 pl-7 text-sm text-accent-strong hover:bg-subtle focus-ring lg:min-h-0"
              >
                {t('nav.allSources')}
              </Link>
              {!sources.length && (
                <Link href="/ingest" className="block rounded-md py-2 pl-7 text-sm text-accent-strong hover:bg-subtle focus-ring">
                  {t('nav.newIngest')}
                </Link>
              )}
              <nav aria-label={t('nav.ingestedSources')} className="mt-0.5">
                {sources.map((source) => (
                  <Link
                    key={source.id}
                    aria-current={pathname === '/sources/' + source.id ? 'page' : undefined}
                    href={withSubjectParam('/sources/' + source.id, subjectSlug)}
                    onClick={onNavigate}
                    title={t('nav.openSource', {
                      name: source.description
                        ? `${source.title} — ${source.description}`
                        : source.title,
                    })}
                    className={cn(
                      'relative flex min-h-11 items-start gap-2 rounded-md py-1.5 pl-5 pr-2 text-sm transition-colors focus-ring lg:min-h-8',
                      pathname === `/sources/${source.id}`
                        ? 'bg-accent-subtle font-semibold text-accent-strong'
                        : 'text-foreground-secondary hover:bg-subtle hover:text-foreground',
                    )}
                  >
                    <FileType2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground-tertiary" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{source.title || source.filename}</span>
                      {source.description && (
                        <span className="mt-0.5 block truncate text-xs leading-4 text-foreground-tertiary">
                          {source.description}
                        </span>
                      )}
                    </span>
                  </Link>
                ))}
              </nav>
            </MotionDisclosure>
          </>
        )}
        {!mobile && (
          <>
            {sectionToggle('tags', Tags, t('nav.tags'), tags.length)}
            <MotionDisclosure open={sections.tags}>
              <nav aria-label={t('nav.tags')}>
                <Link href={withSubjectParam('/tags', subjectSlug)} className="block rounded-md py-2 pl-7 text-sm text-accent-strong hover:bg-subtle focus-ring">
                  {t('nav.allTags')}
                </Link>
                {tags.map(({ tag }) => (
                  <Link key={tag} title={tag} href={withSubjectParam('/tags/' + encodeURIComponent(tag), subjectSlug)}
                    aria-current={pathname === '/tags/' + encodeURIComponent(tag) ? 'page' : undefined}
                    className="flex h-8 items-center gap-2 rounded-md pl-6 pr-2 text-sm text-foreground-secondary hover:bg-subtle aria-[current=page]:text-accent-strong focus-ring">
                    <Hash className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{tag}</span>
                  </Link>
                ))}
              </nav>
            </MotionDisclosure>
          </>
        )}
      </div>
      <div className="grid shrink-0 grid-cols-3 gap-1 border-t border-border px-3 py-1 lg:flex lg:items-center lg:px-4 lg:py-2.5">
        {navItem('/health', Activity, t('nav.health'), criticalCount)}
        {navItem('/history', History, t('nav.history'))}
        {!mobile && (
          <IconButton
            aria-label={t('settings.shortcuts')}
            aria-keyshortcuts={key('shortcuts').aria}
            data-tip={t('settings.shortcuts') + ' · ' + key('shortcuts').display}
            className="tip tip-tr ml-auto"
            onClick={() => useUIStore.getState().setShortcutsDialogOpen(true)}
          >
            <Keyboard aria-hidden />
          </IconButton>
        )}
        <button type="button" aria-label={t('nav.openSettings')}
          aria-keyshortcuts={key('settings').aria}
          data-tip={mobile ? undefined : t('settings.title') + ' · ' + key('settings').display}
          className={cn(
            'flex min-h-14 w-full flex-col items-center justify-center gap-1 rounded-md text-xs font-medium text-foreground-secondary transition-colors hover:bg-subtle hover:text-foreground focus-ring lg:min-h-9 lg:w-9 lg:flex-row lg:text-sm',
            !mobile && 'tip tip-tr',
          )}
          onClick={() => { onNavigate?.(); openSettingsDialog(); }}>
          <Settings2 className="h-[17px] w-[17px]" aria-hidden /><span className="lg:sr-only">{t('settings.title')}</span>
        </button>
      </div>
    </aside>
  );
});
