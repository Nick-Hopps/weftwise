'use client';

import { isPlainEscape } from '@/lib/keyboard';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Command } from 'cmdk';
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  CornerDownLeft,
  FileText,
  FileType2,
  History,
  Keyboard,
  Layers,
  ListChecks,
  Moon,
  Search,
  Settings2,
  Sparkles,
  SquarePlus,
  X,
} from 'lucide-react';
import { SubjectBadge } from '@/components/subjects/subject-badge';
import { useUIStore } from '@/stores/ui-store';
import { useWikiSearch, type SearchScope } from '@/hooks/use-wiki-search';
import { useMotionPresence, type MotionProps } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useSourceDirectory } from '@/hooks/use-source-directory';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { Kbd } from '@/components/ui/kbd';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { cn } from '@/lib/cn';
import { withSubjectParam } from '@/lib/subject-nav';
import { openSearchTab, rememberSearch, resumeHref } from '@/lib/reading-navigation';
import type { SourceListEntry, WorkspaceSearchHit } from '@/lib/contracts';
import {
  buildPaletteCommands,
  matchCommands,
  parseCommandQuery,
  type PaletteCommand,
  type PaletteCommandId,
} from '@/lib/command-items';
import { SearchMark, SearchPreview, Snippet, CommandPreview, SourcePreview } from './search-preview';
import { useI18n } from '@/components/i18n-provider';

interface PreviousSearch {
  query: string;
  scope: SearchScope;
  item: string;
  subject: string | null;
}
const identity = ({ page }: WorkspaceSearchHit) => page.subjectId + ':' + page.slug;
const PREVIOUS_SEARCH = 'weftwise:last-page-search';
const SOURCE_LIMIT = 5;
const COMMAND_SUGGESTION_LIMIT = 4;
const COMMAND_ICONS: Record<PaletteCommandId, typeof Search> = {
  ingest: SquarePlus,
  subjects: Layers,
  health: Activity,
  history: History,
  tasks: ListChecks,
  settings: Settings2,
  shortcuts: Keyboard,
  theme: Moon,
};

type Entry =
  | { kind: 'page'; id: string; hit: WorkspaceSearchHit }
  | { kind: 'source'; id: string; source: SourceListEntry }
  | { kind: 'command'; id: string; command: PaletteCommand };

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

  const presence = useMotionPresence(open);
  return presence.present ? <PageSearch close={toggle} open={open} motion={presence.props} /> : null;
}

function PageSearch({ close, open, motion }: { close: () => void; open: boolean; motion: MotionProps }) {
  const { t } = useI18n();
  const router = useRouter();
  const { apple, key } = useShortcuts();
  const subjectSlug = useCurrentSubject().slug;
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
  const commandQuery = parseCommandQuery(query);
  const commandMode = commandQuery.mode === 'command';
  const commandTerm = commandQuery.mode === 'command' ? commandQuery.term : '';
  // 指令模式不请求页面搜索；常规搜索保持原有防抖、范围与最近阅读语义。
  const { results, isLoading, failed, retry } = useWikiSearch(query, scope, open && !commandMode);
  const { data: sourceDirectory } = useSourceDirectory({ cachedOnly: true });
  const commands = buildPaletteCommands(t, (id) => key(id).display);
  const recent = !query.trim();
  const trimmed = query.trim().toLowerCase();

  const pageEntries: Entry[] = results.map((hit) => ({ kind: 'page', id: identity(hit), hit }));
  // 页面搜索落定后再追加来源与指令，避免加载期间先挂出建议、随后页面分组插到最前。
  const suggestionsReady = !commandMode && !!trimmed && !isLoading && !failed;
  const sourceEntries: Entry[] = !suggestionsReady
    ? []
    : (sourceDirectory ?? [])
        .filter((source) =>
          [source.title, source.filename, source.format, source.description].some((text) =>
            text?.toLowerCase().includes(trimmed),
          ),
        )
        .slice(0, SOURCE_LIMIT)
        .map((source) => ({ kind: 'source', id: 'source:' + source.id, source }));
  const commandEntries: Entry[] = commandMode
    ? matchCommands(commands, commandTerm).map((command) => ({
        kind: 'command',
        id: 'command:' + command.id,
        command,
      }))
    : suggestionsReady
      ? matchCommands(commands, query)
          .slice(0, COMMAND_SUGGESTION_LIMIT)
          .map((command) => ({ kind: 'command', id: 'command:' + command.id, command }))
      : [];
  const entries = [...pageEntries, ...sourceEntries, ...commandEntries];

  // cmdk 会在列表挂载时自动选第一项。仅在显式恢复后的首批结果覆盖一次。
  const selectItem = (next: string) => {
    const preferred = restoreItem.current;
    if (preferred && entries.length) {
      restoreItem.current = null;
      if (entries.some((entry) => entry.id === preferred)) {
        setItem(preferred);
        return;
      }
    }
    setItem(next);
  };
  const names = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const { subjectName, subjectSlug: slug } of results) {
    if (names.has(subjectName) && names.get(subjectName) !== slug) duplicates.add(subjectName);
    names.set(subjectName, slug);
  }

  const selected = entries.find((entry) => entry.id === item) ?? entries[0];
  const nameFor = (hit: WorkspaceSearchHit) =>
    duplicates.has(hit.subjectName) ? hit.subjectName + ' · ' + hit.subjectSlug : hit.subjectName;
  function choose(entry: Entry | undefined, fresh = false) {
    if (!open || !entry) return;
    if (entry.kind === 'page') {
      const hit = entry.hit;
      const { page, subjectSlug: hitSlug, snippet } = hit;
      const href =
        recent && hit.furthest !== undefined && hit.furthest < 100
          ? resumeHref(page.slug, hitSlug)
          : withSubjectParam('/wiki/' + page.slug, hitSlug);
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
      return;
    }
    if (entry.kind === 'source') {
      router.push(withSubjectParam('/sources/' + encodeURIComponent(entry.source.id), subjectSlug));
      close();
      return;
    }
    const { command } = entry;
    if (command.action === 'settings') useUIStore.getState().openSettingsDialog();
    else if (command.action === 'shortcuts') useUIStore.getState().setShortcutsDialogOpen(true);
    else if (command.action === 'theme') useUIStore.getState().toggleDarkMode();
    else if (command.href) router.push(command.href);
    close();
  }
  return (
    <div
      {...motion}
      data-motion="dialog"
      className="search-overlay fixed inset-0 z-command flex items-start justify-center bg-overlay/35 px-3 pt-[5dvh] backdrop-blur-sm md:pt-[14dvh]"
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
          if (isPlainEscape(event.nativeEvent)) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
        className="search-palette w-full max-w-[870px] overflow-hidden rounded-2xl border border-border bg-surface shadow-xl"
      >
        <Command value={item} onValueChange={selectItem} label={t('search.dialog')} shouldFilter={false}>
          <div className="search-field flex h-[66px] items-center gap-3 border-b border-border-subtle px-4 sm:px-5">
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
            {selected?.kind === 'page' && (
              <IconButton
                className="search-new-tab md:hidden"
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
            <div className="search-results flex min-h-0 min-w-0 flex-col">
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
                {commandMode
                  ? t('search.commands')
                  : recent
                    ? t('search.recent')
                    : isLoading
                      ? t('search.searching')
                      : failed
                        ? null
                        : t('search.count', { count: entries.length })}
              </h3>
              <Command.List
                aria-busy={!commandMode && isLoading}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3"
              >
                {!entries.length ? (
                  commandMode ? (
                    <div
                      role="status"
                      className="flex flex-col items-center gap-3 px-3 py-8 text-center text-sm text-foreground-secondary [overflow-wrap:anywhere]"
                    >
                      {t('search.emptyCommand')}
                    </div>
                  ) : (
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
                  )
                ) : (
                  <>
                    {pageEntries.length > 0 && (
                      <Command.Group heading={t('search.pages')}>
                        {pageEntries.map((entry) => {
                          if (entry.kind !== 'page') return null;
                          const hit = entry.hit;
                          const { page, subjectName, subjectSlug: hitSlug, snippet } = hit;
                          return (
                            <Command.Item
                              key={entry.id}
                              value={entry.id}
                              onSelect={() => choose(entry)}
                              onClickCapture={(e) => {
                                if (e.ctrlKey || e.metaKey) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  choose(entry, true);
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
                                  title={hitSlug}
                                >
                                  <SubjectBadge subject={hit.appearance} size="xs" />
                                  <span className="truncate">{subjectName}</span>
                                  {duplicates.has(subjectName) && <span className="truncate">{hitSlug}</span>}
                                  {page.tags?.[0] && <span className="truncate">· {page.tags[0]}</span>}
                                  {recent && hit.furthest !== undefined && (
                                    <span className="shrink-0 tabular-nums">
                                      · {hit.furthest === 100 ? t('reading.read') : hit.furthest + '%'}
                                    </span>
                                  )}
                                </span>
                                {!recent && snippet && (
                                  <span className="search-snippet mt-1 line-clamp-2 text-xs leading-5 text-foreground-secondary [overflow-wrap:anywhere] md:hidden">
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
                        })}
                      </Command.Group>
                    )}
                    {sourceEntries.length > 0 && (
                      <Command.Group heading={t('search.sources')}>
                        {sourceEntries.map((entry) => {
                          if (entry.kind !== 'source') return null;
                          const { source } = entry;
                          return (
                            <Command.Item
                              key={entry.id}
                              value={entry.id}
                              onSelect={() => choose(entry)}
                              className="group flex min-h-14 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm aria-selected:bg-accent-subtle"
                            >
                              <FileType2
                                className="h-4 w-4 shrink-0 text-foreground-secondary group-aria-selected:text-accent-strong"
                                aria-hidden
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium group-aria-selected:text-accent-strong">
                                  {source.title || source.filename}
                                </span>
                                <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-foreground-tertiary">
                                  <span className="shrink-0">{source.format}</span>
                                  {source.description && <span className="truncate">· {source.description}</span>}
                                </span>
                              </span>
                              <CornerDownLeft
                                aria-hidden
                                className="h-3.5 w-3.5 shrink-0 text-accent-strong opacity-0 group-aria-selected:opacity-100"
                              />
                            </Command.Item>
                          );
                        })}
                      </Command.Group>
                    )}
                    {commandEntries.length > 0 && (
                      <Command.Group heading={t('search.commands')}>
                        {commandEntries.map((entry) => {
                          if (entry.kind !== 'command') return null;
                          const { command } = entry;
                          const Icon = COMMAND_ICONS[command.id];
                          return (
                            <Command.Item
                              key={entry.id}
                              value={entry.id}
                              onSelect={() => choose(entry)}
                              className="group flex min-h-14 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm aria-selected:bg-accent-subtle"
                            >
                              <Icon
                                className="h-4 w-4 shrink-0 text-foreground-secondary group-aria-selected:text-accent-strong"
                                aria-hidden
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium group-aria-selected:text-accent-strong">
                                  {command.title}
                                </span>
                                <span className="mt-1 block truncate text-xs text-foreground-tertiary">
                                  {command.description}
                                </span>
                              </span>
                              {command.shortcut && <Kbd>{command.shortcut}</Kbd>}
                            </Command.Item>
                          );
                        })}
                      </Command.Group>
                    )}
                  </>
                )}
              </Command.List>
            </div>
            {selected ? (
              <section
                aria-label={t('search.preview')}
                aria-live="polite"
                className="search-preview hidden min-w-0 flex-col gap-4 overflow-y-auto overscroll-contain border-l border-border-subtle p-7 md:flex"
              >
                {selected.kind === 'page' ? (
                  <SearchPreview
                    key={selected.id + ':' + query}
                    hit={selected.hit}
                    name={nameFor(selected.hit)}
                    query={query}
                    active={open}
                    open={(fresh) => choose(selected, fresh)}
                  />
                ) : selected.kind === 'source' ? (
                  <SourcePreview key={selected.id} source={selected.source} open={() => choose(selected)} />
                ) : (
                  <CommandPreview key={selected.id} command={selected.command} />
                )}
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
            {apple ? '⌘' : t('search.ctrl')} ↵
          </Kbd>
          {t('search.newTab')}
          <Kbd className="ml-auto">Esc</Kbd>
          {t('common.close')}
        </div>
      </div>
    </div>
  );
}
