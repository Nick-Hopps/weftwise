'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  PanelsTopLeft,
  Scan,
  Search,
  Sun,
  Sparkles,
} from 'lucide-react';
import { useUIStore } from '@/stores/ui-store';
import { IconButton } from '@/components/ui/icon-button';
import { Kbd } from '@/components/ui/kbd';
import { useApiFetch } from '@/lib/api-fetch';
import { withSubjectParam } from '@/lib/subject-nav';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { SubjectBadge } from '@/components/subjects/subject-badge';
import { SubjectSwitcher } from './subject-switcher';
import { useReadingDock } from './reading-dock';
import { JobsPanel } from '@/components/shared/jobs-panel';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import type { WorkspaceMode } from './workspace-layout';
import { cn } from '@/lib/cn';
import { displayTitleForSlug } from '@/lib/path-display';
import { wikiSlugFromPath, decodeRouteSegment } from '@/lib/route-params';
import { useShortcuts } from '@/hooks/use-shortcuts';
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
    segments.push({
      label: pathname.startsWith('/wiki/edit/') ? t('wiki.editor.editing') : t('nav.wiki'),
      href: withSubjectParam('/', subjectSlug),
    });
    segments.push({ label: displayTitleForSlug(slug, pages) });
  } else if (pathname.startsWith('/tags/')) {
    segments.push({ label: t('nav.tags'), href: '/tags' });
    segments.push({ label: decodeRouteSegment(pathname.slice(6)) });
  } else {
    const labels: Record<string, string> = {
      ingest: t('ingest.title'),
      tags: t('nav.tags'),
      subjects: t('subjects.label'),
      sources: t('nav.sources'),
      health: t('nav.health'),
      history: t('nav.history'),
      tasks: t('tasks.title'),
    };
    segments.push({ label: labels[pathname.split('/')[1]] ?? t('nav.wiki') });
  }

  return (
    <nav aria-label={t('nav.breadcrumb')} className="flex items-center gap-1.5 min-w-0">
      {segments.map((seg, idx) => {
        const last = idx === segments.length - 1;
        return (
          <span key={idx} className={cn('flex min-w-0 items-center gap-1.5', !last && 'shrink-0')}>
            {idx > 0 && <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-foreground-tertiary" />}
            {seg.href && !last ? (
              <Link
                href={seg.href}
                className="text-sm text-foreground-secondary hover:text-foreground transition-colors truncate"
              >
                {seg.label}
              </Link>
            ) : (
              <span
                title={seg.label}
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

interface HeaderProps {
  navigation: boolean;
  desktop: boolean;
  comparing: boolean;
  mode: WorkspaceMode;
  onModeChange: (mode: WorkspaceMode) => void;
  onCollapse: () => void;
  contextOpen: boolean;
  onToggleContext: () => void;
}

export function Header({
  navigation,
  desktop,
  comparing,
  mode,
  onModeChange,
  onCollapse,
  contextOpen,
  onToggleContext,
}: HeaderProps) {
  const { t } = useI18n();
  const pathname = usePathname();
  const { key } = useShortcuts();
  const searchLabel = t('nav.openSearch', { keys: key('search').display });
  const askLabel = t('nav.askWikiShortcut', { keys: key('ask').display });
  const dock = useReadingDock();
  const router = useRouter();
  const { name, id, byId } = useSubjectDirectory();
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);
  const toggleCommandPalette = useUIStore((s) => s.toggleCommandPalette);
  const toggleDarkMode = useUIStore((s) => s.toggleDarkMode);
  const darkMode = useUIStore((s) => s.darkMode);
  const openAskAi = useUIStore((s) => s.openAskAi);
  const article = pathname.startsWith('/wiki/') && !pathname.startsWith('/wiki/edit/');
  const collapseLabel = t(navigation ? 'nav.collapse' : 'nav.expand');
  const modes = [
    ['standard', 'nav.standardMode', PanelsTopLeft],
    ['reading', 'nav.readingMode', BookOpen],
    ['focus', 'nav.focusMode', Scan],
  ] as const;

  return (
    <header className="relative z-header flex h-header shrink-0 items-center gap-1 border-b border-border-subtle bg-surface px-2 sm:gap-2 sm:px-4 lg:pr-5">
      <IconButton onClick={toggleSidebar} aria-keyshortcuts={key('navigation').aria} aria-label={t('nav.openNavigation')} className="lg:hidden">
        <Menu />
      </IconButton>
      {!comparing && (
        <IconButton
          onClick={onCollapse}
          aria-label={collapseLabel}
          aria-expanded={navigation}
          className="tip tip-bl hidden lg:inline-flex"
          aria-keyshortcuts={key('navigation').aria}
          data-tip={collapseLabel + ' · ' + key('navigation').display}
        >
          {navigation ? <PanelLeftClose /> : <PanelLeftOpen />}
        </IconButton>
      )}
      <div className="hidden shrink-0 items-center lg:flex">
        <IconButton size="sm" aria-label={t('nav.back')} title={t('nav.back')} onClick={() => router.back()}>
          <ChevronLeft />
        </IconButton>
        <IconButton
          size="sm"
          aria-label={t('nav.forward')}
          title={t('nav.forward')}
          onClick={() => router.forward()}
        >
          <ChevronRight />
        </IconButton>
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {navigation ? (
          <span className="flex max-w-[35%] shrink-0 items-center gap-1.5 text-sm text-foreground-secondary" title={name}>
            <SubjectBadge subject={id ? byId.get(id) : undefined} size="xs" />
            <span className="truncate">{name}</span>
          </span>
        ) : (
          <SubjectSwitcher />
        )}
        <ChevronRight aria-hidden className="hidden h-3.5 w-3.5 shrink-0 text-foreground-tertiary lg:block" />
        <div className="hidden min-w-0 lg:flex">
          <Breadcrumb pathname={pathname} />
        </div>
      </div>
      {!navigation &&
        (desktop ? (
          <IconButton
            onClick={toggleCommandPalette}
            aria-label={searchLabel}
            aria-keyshortcuts={key('search').aria}
            title={searchLabel}
          >
            <Search />
          </IconButton>
        ) : (
          <button
            type="button"
            onClick={toggleCommandPalette}
            aria-label={searchLabel}
            aria-keyshortcuts={key('search').aria}
            className="hidden h-9 items-center gap-2 rounded-md border border-border bg-canvas px-3 text-sm text-foreground-tertiary hover:bg-subtle focus-ring sm:flex"
          >
            <Search className="h-4 w-4" aria-hidden />
            {t('nav.searchPrompt')}
            <Kbd>{key('search').display}</Kbd>
          </button>
        ))}
      {article && desktop && !comparing && (
        <div
          role="group"
          aria-label={t('nav.layout')}
          className="mr-1 flex shrink-0 items-center gap-0.5"
        >
          {modes.map(([value, label, Icon]) => (
            <IconButton
              key={value}
              size="sm"
              onClick={() => onModeChange(value)}
              aria-label={t(label)}
              aria-pressed={mode === value}
              aria-keyshortcuts={value === 'focus' ? key('focus').aria : undefined}
              data-tip={value === 'focus' ? t(label) + ' · ' + key('focus').display : t(label)}
              className={cn(
                'tip tip-b h-8 w-8 [&>svg]:h-[17px] [&>svg]:w-[17px]',
                mode === value &&
                  'bg-accent-subtle text-accent-strong hover:bg-accent-subtle hover:text-accent-strong',
              )}
            >
              <Icon />
            </IconButton>
          ))}
        </div>
      )}
      {article && desktop && (
        <div ref={dock?.setActionSlot} className="flex shrink-0 items-center gap-1 border-r border-border-subtle pr-2 empty:hidden"/>
      )}
      <JobsPanel quiet={mode === 'focus' || comparing} />
      <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
        {!desktop && (
          <IconButton onClick={toggleCommandPalette} aria-label={t('nav.search')} className="sm:hidden">
            <Search />
          </IconButton>
        )}
        <IconButton
          onClick={toggleDarkMode}
          aria-label={darkMode ? t('nav.lightMode') : t('nav.darkMode')}
          data-tip={darkMode ? t('nav.lightMode') : t('nav.darkMode')}
          className="tip tip-br"
        >
          {darkMode ? <Sun /> : <Moon />}
        </IconButton>
        <button
          type="button"
          onClick={() => openAskAi()}
          aria-label={askLabel}
          aria-keyshortcuts={key('ask').aria}
          data-tip={askLabel}
          className="tip tip-br inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[13px] font-semibold text-accent-fg transition-colors hover:bg-accent-hover focus-ring sm:mx-1 sm:px-3"
        >
          <Sparkles className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{t('nav.ask')}</span>
        </button>
        {article && !comparing && (
          <IconButton
            onClick={onToggleContext}
            aria-pressed={contextOpen}
            aria-label={contextOpen ? t('nav.closeContext') : t('nav.openContext')}
            aria-keyshortcuts={key('context').aria}
            data-tip={t(contextOpen ? 'nav.hideContext' : 'nav.showContext') + ' · ' + key('context').display}
            className={cn(
              'tip tip-br',
              contextOpen && 'bg-accent-subtle text-accent-strong hover:bg-accent-subtle hover:text-accent-strong',
            )}
          >
            <PanelRight />
          </IconButton>
        )}
      </div>
    </header>
  );
}
