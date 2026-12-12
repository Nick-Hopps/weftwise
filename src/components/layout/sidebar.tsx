'use client';

import { MotionDisclosure } from '@/components/ui/motion-disclosure';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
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
  Pin,
  Plus,
  Settings2,
} from 'lucide-react';
import { useApiFetch } from '@/lib/api-fetch';
import { withSubjectParam } from '@/lib/subject-nav';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { IconButton } from '@/components/ui/icon-button';
import { SectionLabel } from '@/components/ui/panel';
import { Separator } from '@/components/ui/separator';
import { useUIStore } from '@/stores/ui-store';
import { cn } from '@/lib/cn';
import { Tag } from '@/components/ui/tag';
import { wikiSlugFromPath } from '@/lib/route-params';
import { WeftwiseMark } from '@/components/shared/weftwise-mark';
import { useLintSummary } from '@/hooks/use-lint-summary';
import { useI18n } from '@/components/i18n-provider';
import { groupPagesInOrder } from './sidebar-order';

interface PageItem {
  slug: string;
  title: string;
  path: string;
  tags: string[];
  updatedAt: string;
}

interface SourceItem {
  id: string;
  filename: string;
  format?: string;
  title: string;
  description?: string;
}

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

interface SidebarProps {
  onNavigate?: () => void;
}

export function Sidebar({ onNavigate }: SidebarProps = {}) {
  const { t } = useI18n();
  const pathname = usePathname();
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [sourcesOpen, setSourcesOpen] = useState(true);
  const openSettingsDialog = useUIStore((s) => s.openSettingsDialog);
  const apiFetch = useApiFetch();
  const { id: subjectId, slug: subjectSlug } = useCurrentSubject();
  const home = withSubjectParam('/', subjectSlug);

  const { data: lintSummary } = useLintSummary(false);
  const criticalCount = lintSummary?.bySeverity.critical ?? 0;

  const { data: allPages = [], isLoading } = useQuery({
    queryKey: ['pages', subjectId],
    queryFn: async () => {
      const res = await apiFetch('/api/pages');
      if (!res.ok) return [] as PageItem[];
      return (await res.json()) as PageItem[];
    },
    staleTime: 30_000,
    enabled: !!subjectId,
  });

  const { data: sources = [] } = useQuery({
    queryKey: ['sources', subjectId],
    queryFn: async () => {
      const res = await apiFetch('/api/sources');
      if (!res.ok) return [] as SourceItem[];
      const body = (await res.json()) as { sources?: SourceItem[] };
      return body.sources ?? [];
    },
    staleTime: 30_000,
    enabled: !!subjectId,
  });

  // `/api/pages` 已按主题学习路线排序，这里保持服务端顺序，不按标题重排
  const visiblePages = useMemo(() => allPages.filter((p) => !isMetaPage(p)), [allPages]);

  const metaPages = useMemo(
    () => sortMetaPages(allPages.filter(isMetaPage)),
    [allPages],
  );

  const groups = useMemo(() => groupPagesInOrder(visiblePages, groupKeyFor), [visiblePages]);

  const totalAll = visiblePages.length;
  const currentSlug = wikiSlugFromPath(pathname);
  const isActive = (slug: string) => currentSlug === slug;
  const navItem = (href: string, Icon: typeof Compass, name: string, count = 0) => {
    const active = href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(href + '/');
    return (
      <Link href={href === '/' ? home : href} onClick={onNavigate} aria-current={active ? 'page' : undefined}
        className={cn('flex min-h-10 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors focus-ring',
          active ? 'bg-accent-subtle font-semibold text-accent-strong' : 'text-foreground-secondary hover:bg-subtle hover:text-foreground')}>
        <Icon className="h-[17px] w-[17px] shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {count > 0 && <Tag tone="danger">{count}</Tag>}
      </Link>
    );
  };
  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <aside className="workspace-sidebar flex h-full w-full flex-col overflow-hidden border-r border-border-subtle bg-canvas" aria-label={t('nav.wikiNavigation')}>
      {onNavigate && (
        <div className="flex h-header shrink-0 items-center justify-between border-b border-border-subtle px-4">
          <Link href={home} onClick={onNavigate} className="inline-flex items-center gap-2 font-display text-lg font-bold focus-ring">
            <WeftwiseMark size={32} />weftwise
          </Link>
          <IconButton onClick={onNavigate} aria-label={t('common.close')}><X /></IconButton>
        </div>
      )}
      <nav aria-label={t('nav.tools')} className="shrink-0 space-y-0.5 p-3">
        {navItem('/', Compass, t('nav.explore'))}
        {navItem('/subjects', Layers, t('subjects.label'))}
        {navItem('/ingest', Plus, t('nav.newIngest'))}
        {navItem('/tags', Hash, t('nav.tags'))}
      </nav>
      <Separator className="bg-border-subtle" />

      {/* Scrollable content */}
      <div className="workspace-sidebar-pages flex-1 overflow-y-auto py-3">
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
                    'relative flex h-10 items-center gap-2.5 lg:h-9 rounded-md px-2 text-sm transition-colors focus-ring',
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

        {isLoading ? (
          <div className="px-3 py-3 space-y-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-4 rounded bg-subtle animate-pulse" />
            ))}
          </div>
        ) : totalAll === 0 ? (
          <p className="px-4 py-6 text-xs text-foreground-tertiary italic text-center">
            {t('nav.noPages')}
          </p>
        ) : (
          <div className="px-2 space-y-2">
            {groups.map(([groupKey, items]) => {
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
                    className="w-full flex items-center justify-between px-2 h-8 rounded-md text-xs font-semibold text-foreground-tertiary hover:text-foreground hover:bg-subtle transition-colors focus-ring"
                  >
                    <span className="flex items-center gap-1.5 uppercase tracking-normal">
                      <ChevronDown
                        className={cn('h-3 w-3 transition-transform', collapsed && '-rotate-90')}
                      />
                      {groupName}
                    </span>
                    <span className="tabular-nums text-xs font-normal normal-case tracking-normal">
                      {items.length}
                    </span>
                  </button>
                  <MotionDisclosure open={!collapsed}>
                    <nav aria-label={t('nav.groupPages', { group: groupName })} className="mt-0.5">
                      {items.map((page) => (
                        <Link
                          key={page.slug}
                          aria-current={isActive(page.slug) ? 'page' : undefined}
                          title={page.title}
                          href={withSubjectParam('/wiki/' + page.slug, subjectSlug)}
                          onClick={onNavigate}
                          className={cn(
                            'relative flex h-10 items-center gap-2.5 lg:h-9 rounded-md pl-5 pr-2 text-sm transition-colors focus-ring',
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
                  </MotionDisclosure>
                </div>
              );
            })}
          </div>
        )}

        {/* Sources — the original documents ingested into this subject */}
        {sources.length > 0 && (
          <div className="px-2 mt-2">
            <button
              type="button"
              onClick={() => setSourcesOpen((o) => !o)}
              aria-expanded={sourcesOpen}
              className="w-full flex items-center justify-between px-2 h-8 rounded-md text-xs font-semibold text-foreground-tertiary hover:text-foreground hover:bg-subtle transition-colors focus-ring"
            >
              <span className="flex items-center gap-1.5 uppercase tracking-normal">
                <ChevronDown
                  className={cn('h-3 w-3 transition-transform', !sourcesOpen && '-rotate-90')}
                />
                {t('nav.sources')}
              </span>
              <span className="tabular-nums text-xs font-normal normal-case tracking-normal">
                {sources.length}
              </span>
            </button>
            <MotionDisclosure open={sourcesOpen}>
              <nav aria-label={t('nav.ingestedSources')} className="mt-0.5">
                {sources.map((source) => (
                  <Link
                    key={source.id}
                    aria-current={pathname === '/sources/' + source.id ? 'page' : undefined}
                    href={`/sources/${source.id}`}
                    onClick={onNavigate}
                    title={t('nav.openSource', {
                      name: source.description
                        ? `${source.title} — ${source.description}`
                        : source.title,
                    })}
                    className={cn(
                      'relative flex min-h-8 items-start gap-2 rounded-md py-1.5 pl-5 pr-2 text-sm transition-colors focus-ring',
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
          </div>
        )}
      </div>

      <div className="shrink-0 space-y-0.5 border-t border-border-subtle px-3 py-3">
        {navItem('/health', Activity, t('nav.health'), criticalCount)}
        {navItem('/history', History, t('nav.history'))}
        <button type="button" aria-label={t('nav.openSettings')}
          className="flex min-h-10 w-full items-center gap-3 rounded-md px-3 text-sm font-medium text-foreground-secondary transition-colors hover:bg-subtle hover:text-foreground focus-ring"
          onClick={() => { onNavigate?.(); openSettingsDialog(); }}>
          <Settings2 className="h-[17px] w-[17px]" aria-hidden />{t('settings.title')}
        </button>
      </div>
    </aside>
  );
}
