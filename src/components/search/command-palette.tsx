'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Command } from 'cmdk';
import { ArrowUpRight, BookOpen, CornerDownLeft, FileText, Search, Sparkles, X } from 'lucide-react';
import { SubjectBadge } from '@/components/subjects/subject-badge';
import { useUIStore } from '@/stores/ui-store';
import { useWikiSearch, type SearchScope } from '@/hooks/use-wiki-search';
import { useMotionPresence, type MotionProps } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { Kbd } from '@/components/ui/kbd';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { cn } from '@/lib/cn';
import { withSubjectParam } from '@/lib/subject-nav';
import { openSearchTab, rememberSearch, resumeHref } from '@/lib/reading-navigation';
import type { WorkspaceSearchHit } from '@/lib/contracts';
import { SearchMark, SearchPreview, Snippet } from './search-preview';
import { useI18n } from '@/components/i18n-provider';

interface PreviousSearch {
  query: string;
  scope: SearchScope;
  item: string;
  subject: string | null;
}
const identity = ({ page }: WorkspaceSearchHit) => page.subjectId + ':' + page.slug;
const PREVIOUS_SEARCH = 'weftwise:last-page-search';

function lastSearch(): PreviousSearch | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(PREVIOUS_SEARCH) ?? 'null');
    if (
      typeof value?.query === 'string' &&
      typeof value?.item === 'string' &&
      (value.scope === 'all' || value.scope === 'current')
    )
      return value;
  } catch {
    /* 隐私模式下仍然可以搜索 */
  }
  return null;
}

export function CommandPalette() {
  const open = useUIStore((s) => s.commandPaletteOpen);
  const toggle = useUIStore((s) => s.toggleCommandPalette);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !e.repeat && !e.isComposing) {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [toggle]);

  const presence = useMotionPresence(open);
  return presence.present ? <PageSearch close={toggle} open={open} motion={presence.props} /> : null;
}

function PageSearch({ close, open, motion }: { close: () => void; open: boolean; motion: MotionProps }) {
  const { t } = useI18n();
  const router = useRouter();
  const dialog = useDialogFocus(open);
  const field = useRef<HTMLInputElement>(null);
  const [previous, setPrevious] = useState<PreviousSearch | null>(null);
  const restoreItem = useRef<string | null>(null);
  const [item, setItem] = useState('');
  const subject = useUIStore((s) => s.currentSubjectId);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('all');
  useLayoutEffect(() => {
    if (!open) return;
    restoreItem.current = null;
    setPrevious(lastSearch());
    setItem('');
    setQuery('');
    setScope('all');
  }, [open]);
  const { results, isLoading, failed, retry } = useWikiSearch(query, scope, open);
  // cmdk 会在列表挂载时自动选第一项。仅在显式恢复后的首批结果覆盖一次。
  const selectItem = (next: string) => {
    const preferred = restoreItem.current;
    if (preferred && results.length) {
      restoreItem.current = null;
      if (results.some(({ page }) => page.subjectId + ':' + page.slug === preferred)) {
        setItem(preferred);
        return;
      }
    }
    setItem(next);
  };
  const names = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const { subjectName, subjectSlug } of results) {
    if (names.has(subjectName) && names.get(subjectName) !== subjectSlug) duplicates.add(subjectName);
    names.set(subjectName, subjectSlug);
  }

  const selected = results.find((hit) => identity(hit) === item) ?? results[0];
  const recent = !query.trim();
  const nameFor = (hit: WorkspaceSearchHit) =>
    duplicates.has(hit.subjectName) ? hit.subjectName + ' · ' + hit.subjectSlug : hit.subjectName;
  function choose(hit: WorkspaceSearchHit, fresh = false) {
    if (!open) return;
    const { page, subjectSlug, snippet } = hit;
    const href =
      recent && hit.furthest !== undefined && hit.furthest < 100
        ? resumeHref(page.slug, subjectSlug)
        : withSubjectParam('/wiki/' + page.slug, subjectSlug);
    if (!recent) {
      try {
        sessionStorage.setItem(PREVIOUS_SEARCH, JSON.stringify({ query, scope, subject, item: identity(hit) }));
      } catch {
        /* 隐私模式下仍可打开。 */
      }
    }
    if (fresh) openSearchTab(href, page.subjectId, page.slug, query, snippet);
    else if (recent) router.push(href);
    else if (!rememberSearch(page.subjectId, page.slug, query, snippet)) router.push(href, { scroll: false });
    close();
  }
  return (
    <div
      {...motion}
      data-motion="dialog"
      className="fixed inset-0 z-command flex items-start justify-center bg-overlay/35 px-3 pt-[5dvh] backdrop-blur-sm md:pt-[14dvh]"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('search.dialog')}
        onKeyDownCapture={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) {
            event.stopPropagation();
            return;
          }
          if (event.key !== 'Enter') return;
          if (event.target instanceof HTMLButtonElement) {
            event.stopPropagation();
            return;
          }
          if (event.target === field.current) {
            event.preventDefault();
            event.stopPropagation();
            if (selected) choose(selected, event.metaKey || event.ctrlKey);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            close();
          }
        }}
        className="search-palette w-full max-w-[870px] overflow-hidden rounded-2xl border border-border bg-surface shadow-xl"
      >
        <Command value={item} onValueChange={selectItem} label={t('search.dialog')} shouldFilter={false}>
          <div className="flex h-[66px] items-center gap-3 border-b border-border-subtle px-4 sm:px-5">
            <Search aria-hidden className="h-5 w-5 shrink-0 text-foreground-secondary" />
            <Command.Input
              ref={field}
              data-initial-focus
              value={query}
              onValueChange={(value) => {
                restoreItem.current = null;
                setQuery(value);
                setItem('');
              }}
              placeholder={t('search.placeholder')}
              className="min-w-0 flex-1 bg-transparent text-base text-foreground placeholder:text-foreground-tertiary focus:outline-none"
            />
            {selected && (
              <IconButton
                className="md:hidden"
                aria-label={t('search.newTab')}
                onClick={() => choose(selected, true)}
              >
                <ArrowUpRight />
              </IconButton>
            )}
            <IconButton aria-label={t('common.close')} onClick={close}>
              <X />
            </IconButton>
          </div>
          <div className="grid h-[min(70dvh,500px)] min-h-0 md:h-[min(55dvh,490px)] md:grid-cols-[40%_60%]">
            <div className="flex min-h-0 min-w-0 flex-col">
              <div
                className="mx-3.5 mt-3.5 flex max-w-full shrink-0 gap-0.5 self-start rounded-lg bg-subtle p-[3px]"
                role="group"
                aria-label={t('search.scope')}
              >
                {(['all', 'current'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={scope === value}
                    onClick={() => {
                      restoreItem.current = null;
                      setScope(value);
                      setItem('');
                      field.current?.focus();
                    }}
                    className={cn(
                      'rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-ring',
                      scope === value
                        ? 'bg-surface text-accent-strong shadow-xs'
                        : 'text-foreground-secondary hover:text-foreground',
                    )}
                  >
                    {t(value === 'all' ? 'search.all' : 'search.current')}
                  </button>
                ))}
              </div>
              {recent && previous && (previous.scope === 'all' || previous.subject === subject) && (
                <button
                  className="mx-4 mt-3 shrink-0 truncate rounded text-left text-xs text-link hover:underline focus-ring"
                  onClick={() => {
                    setQuery(previous.query);
                    setScope(previous.scope);
                    restoreItem.current = previous.item;
                    field.current?.focus();
                  }}
                >
                  {t('search.resume', { query: previous.query })}
                </button>
              )}
              <h3 className="mx-5 mb-1 mt-3.5 text-xs font-medium text-foreground-tertiary" aria-live="polite">
                {recent
                  ? t('search.recent')
                  : isLoading
                    ? t('search.searching')
                    : failed
                      ? null
                      : t('search.count', { count: results.length })}
              </h3>
              <Command.List
                aria-busy={isLoading}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3"
              >
                {!results.length ? (
                  <div
                    role={failed ? 'alert' : 'status'}
                    className="flex flex-col items-center gap-3 px-3 py-8 text-center text-sm text-foreground-secondary [overflow-wrap:anywhere]"
                  >
                    {failed
                      ? t('search.failed')
                      : recent
                        ? t('search.hint')
                        : isLoading
                          ? null
                          : t('search.empty', { query })}
                    {isLoading && (
                      <div aria-hidden className="h-10 w-full animate-pulse rounded-md bg-subtle" />
                    )}
                    {!recent && !failed && !isLoading && (
                      <>
                        {scope === 'current' && (
                          <Button
                            intent="outline"
                            onClick={() => {
                              setScope('all');
                              field.current?.focus();
                            }}
                          >
                            {t('search.all')}
                          </Button>
                        )}
                        <Button intent="secondary" onClick={() => useUIStore.getState().askAboutSearch(query)}>
                          <Sparkles aria-hidden className="h-4 w-4" />
                          {t('search.ask')}
                        </Button>
                      </>
                    )}
                    {failed && (
                      <Button
                        intent="outline"
                        onClick={() => {
                          retry();
                          field.current?.focus();
                        }}
                      >
                        {t('common.retry')}
                      </Button>
                    )}
                  </div>
                ) : (
                  results.map((hit) => {
                    const { page, subjectName, subjectSlug, snippet } = hit;
                    return (
                      <Command.Item
                        key={identity(hit)}
                        value={identity(hit)}
                        onSelect={() => choose(hit)}
                        onClickCapture={(e) => {
                          if (e.ctrlKey || e.metaKey) {
                            e.preventDefault();
                            e.stopPropagation();
                            choose(hit, true);
                          }
                        }}
                        className="group flex min-h-16 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm aria-selected:bg-accent-subtle"
                      >
                        <FileText
                          className="h-4 w-4 shrink-0 text-foreground-secondary group-aria-selected:text-accent-strong"
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1">
                          <span
                            className="block truncate font-medium group-aria-selected:text-accent-strong"
                            title={page.title}
                          >
                            <SearchMark text={page.title || page.slug} query={query} />
                          </span>
                          <span
                            className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-foreground-tertiary"
                            title={subjectSlug}
                          >
                            <SubjectBadge subject={hit.appearance} size="xs" />
                            <span className="truncate">{subjectName}</span>
                            {duplicates.has(subjectName) && <span className="truncate">{subjectSlug}</span>}
                            {page.tags?.[0] && <span className="truncate">· {page.tags[0]}</span>}
                            {recent && hit.furthest !== undefined && (
                              <span className="shrink-0 tabular-nums">
                                · {hit.furthest === 100 ? t('reading.read') : hit.furthest + '%'}
                              </span>
                            )}
                          </span>
                          {!recent && snippet && (
                            <span className="mt-1 line-clamp-2 text-xs leading-5 text-foreground-secondary [overflow-wrap:anywhere] md:hidden">
                              <Snippet text={snippet} />
                            </span>
                          )}
                        </span>
                        <CornerDownLeft
                          aria-hidden
                          className="h-3.5 w-3.5 shrink-0 text-accent-strong opacity-0 group-aria-selected:opacity-100"
                        />
                      </Command.Item>
                    );
                  })
                )}
              </Command.List>
            </div>
            {selected ? (
              <section
                aria-label={t('search.preview')}
                aria-live="polite"
                className="search-preview hidden min-w-0 flex-col gap-4 overflow-y-auto overscroll-contain border-l border-border-subtle p-7 md:flex"
              >
                <SearchPreview
                  key={identity(selected) + ':' + query}
                  hit={selected}
                  name={nameFor(selected)}
                  query={query}
                  active={open}
                  open={(fresh) => choose(selected, fresh)}
                />
              </section>
            ) : (
              <div
                aria-hidden
                className="search-preview hidden place-content-center border-l border-border-subtle md:grid"
              >
                <BookOpen className="h-10 w-10 text-foreground-disabled" strokeWidth={1.3} />
              </div>
            )}
          </div>
        </Command>
        <div className="hidden items-center gap-2 border-t border-border-subtle px-5 py-3 text-xs text-foreground-tertiary md:flex">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>
          {t('search.move')}
          <Kbd className="ml-3">↵</Kbd>
          {t('search.open')}
          <Kbd className="ml-3">
            {typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? '⌘' : t('search.ctrl')} ↵
          </Kbd>
          {t('search.newTab')}
          <Kbd className="ml-auto">Esc</Kbd>
          {t('common.close')}
        </div>
      </div>
    </div>
  );
}
