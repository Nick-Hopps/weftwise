'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Menu, Moon, PanelLeftClose, PanelLeftOpen, PanelRight, Search, Sun, Sparkles } from 'lucide-react';
import { useUIStore } from '@/stores/ui-store';
import { IconButton } from '@/components/ui/icon-button';
import { Kbd } from '@/components/ui/kbd';
import { useApiFetch } from '@/lib/api-fetch';
import { withSubjectParam } from '@/lib/subject-nav';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { SubjectSwitcher } from './subject-switcher';
import { IngestPill } from './ingest-pill';
import { WeftwiseMark } from '@/components/shared/weftwise-mark';
import { cn } from '@/lib/cn';
import { displayTitleForSlug } from '@/lib/path-display';
import { wikiSlugFromPath, decodeRouteSegment } from '@/lib/route-params';
import { useI18n } from '@/components/i18n-provider';

interface PageLite {
  slug: string;
  title: string;
}

function Breadcrumb({ pathname }: { pathname: string }) {
  const { t } = useI18n();
  const apiFetch = useApiFetch();
  const { id: subjectId, slug: subjectSlug } = useCurrentSubject();
  const { data: pages } = useQuery({
    queryKey: ['pages', subjectId],
    queryFn: async () => {
      const res = await apiFetch('/api/pages');
      if (!res.ok) return [] as PageLite[];
      return (await res.json()) as PageLite[];
    },
    staleTime: 30_000,
    enabled: !!subjectId,
  });

  const segments: Array<{ label: string; href?: string }> = [];
  if (pathname === '/' || pathname === '') {
    segments.push({ label: t('nav.explore') });
  } else if (pathname.startsWith('/wiki/')) {
    const slug = wikiSlugFromPath(pathname) ?? '';
    segments.push({ label: pathname.startsWith('/wiki/edit/') ? t('wiki.editor.editing') : t('nav.wiki'), href: withSubjectParam('/', subjectSlug) });
    segments.push({ label: displayTitleForSlug(slug, pages) });
  } else if (pathname.startsWith('/tags/')) {
    segments.push({ label: t('nav.tags'), href: '/tags' });
    segments.push({ label: decodeRouteSegment(pathname.slice(6)) });
  } else {
    const labels: Record<string, string> = {
      ingest: t('ingest.title'), tags: t('nav.tags'), subjects: t('subjects.label'),
      sources: t('nav.sources'), health: t('nav.health'), history: t('nav.history'),
    };
    segments.push({ label: labels[pathname.split('/')[1]] ?? t('nav.wiki') });
  }

  return (
    <nav aria-label={t('nav.breadcrumb')} className="flex items-center gap-1.5 min-w-0">
      {segments.map((seg, idx) => {
        const last = idx === segments.length - 1;
        return (
          <span key={idx} className="flex items-center gap-1.5 min-w-0">
            {idx > 0 && (
              <span aria-hidden className="text-foreground-tertiary text-xs">/</span>
            )}
            {seg.href && !last ? (
              <Link
                href={seg.href}
                className="text-sm text-foreground-secondary hover:text-foreground transition-colors truncate"
              >
                {seg.label}
              </Link>
            ) : (
              <span
                className={cn(
                  'text-sm truncate',
                  last ? 'text-foreground font-medium' : 'text-foreground-secondary',
                )}
              >
                {seg.label}
              </span>
            )}
          </span>
        );
      })}
    </nav>
  );
}

export function Header({ collapsed, sidebarWidth, onCollapse }: {
  collapsed: boolean;
  sidebarWidth: number;
  onCollapse: () => void;
}) {
  const { t } = useI18n();
  const pathname = usePathname() ?? '/';
  const {
    currentSubjectSlug,
    toggleSidebar,
    toggleCommandPalette,
    toggleDarkMode,
    darkMode,
    contextPanelOpen,
    toggleContextPanel,
    openAskAi,
  } = useUIStore();

  const isWikiRoute = pathname.startsWith('/wiki/');

  return (
    <header className="relative z-header flex h-header shrink-0 items-center gap-1 border-b border-border-subtle bg-surface px-2 sm:gap-3 sm:px-4 lg:pl-0 lg:pr-6">
      <div className={cn('workspace-brand hidden h-full shrink-0 items-center justify-between gap-1 lg:flex',
        collapsed ? 'pl-5' : 'border-r border-border-subtle bg-canvas pl-5 pr-3')}
        style={{ width: collapsed ? 92 : sidebarWidth }}>
        <Link href={withSubjectParam('/', currentSubjectSlug)} aria-label={t('nav.home')} className="flex min-w-0 items-center gap-2 rounded-sm focus-ring">
          <WeftwiseMark size={32} />
          {!collapsed && <span className="truncate font-display text-[19px] font-bold tracking-tight">weftwise</span>}
          {!collapsed && sidebarWidth >= 244 && <span lang="zh-Hans" className="text-xs text-foreground-tertiary">织识</span>}
        </Link>
        <IconButton onClick={onCollapse} aria-label={t(collapsed ? 'nav.expand' : 'nav.collapse')}
          aria-expanded={!collapsed} className="tip tip-b" data-tip={t(collapsed ? 'nav.expand' : 'nav.collapse')}>
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </IconButton>
      </div>
      <IconButton onClick={toggleSidebar} aria-label={t('nav.openNavigation')} className="lg:hidden">
        <Menu />
      </IconButton>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <SubjectSwitcher />
        <span aria-hidden className="hidden text-sm text-border-strong lg:inline">/</span>
        <div className="hidden min-w-0 lg:flex">
          <Breadcrumb pathname={pathname} />
        </div>
      </div>
      <button
        type="button" onClick={toggleCommandPalette} aria-label={t('nav.openSearch')} aria-describedby="search-default-scope"
        className="hidden h-9 w-[clamp(192px,26vw,420px)] items-center gap-2.5 rounded-md border border-border bg-canvas px-3 text-sm text-foreground-tertiary transition-colors hover:border-border-strong hover:bg-subtle focus-ring sm:flex"
      >
        <Search className="h-4 w-4" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-left">{t('nav.searchPrompt')}</span>
        <span id="search-default-scope" className="hidden shrink-0 text-xs text-foreground-secondary lg:inline">{t('search.all')}</span>
        <Kbd className="bg-surface">⌘K</Kbd>
      </button>
      <IngestPill />
      <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
        <IconButton onClick={toggleCommandPalette} aria-label={t('nav.search')} aria-describedby="search-default-scope" className="sm:hidden">
          <Search />
        </IconButton>
        <button type="button" onClick={() => openAskAi()} aria-label={t('nav.askWikiShortcut')}
          data-tip={t('nav.askWikiShortcut')} className="tip tip-b inline-flex h-9 items-center gap-2 rounded-md bg-accent px-2.5 text-sm font-medium text-accent-fg transition-colors hover:bg-accent-hover focus-ring sm:mr-2 sm:px-4">
          <Sparkles className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{t('nav.ask')}</span>
        </button>
        <IconButton onClick={toggleDarkMode} aria-label={darkMode ? t('nav.lightMode') : t('nav.darkMode')}
          data-tip={darkMode ? t('nav.lightMode') : t('nav.darkMode')} className="tip tip-br">
          {darkMode ? <Sun /> : <Moon />}
        </IconButton>
        {isWikiRoute && (
          <IconButton
            onClick={toggleContextPanel} aria-pressed={contextPanelOpen}
            aria-label={contextPanelOpen ? t('nav.closeContext') : t('nav.openContext')}
            data-tip={contextPanelOpen ? t('nav.hideContext') : t('nav.showContext')}
            className={cn('tip tip-br', contextPanelOpen && 'bg-accent-subtle text-accent-strong')}
          >
            <PanelRight />
          </IconButton>
        )}
      </div>
    </header>
  );
}
