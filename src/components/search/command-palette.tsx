'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Command } from 'cmdk';
import { ArrowRight, FileText, Search, X } from 'lucide-react';
import { useUIStore } from '@/stores/ui-store';
import { useWikiSearch, type SearchScope } from '@/hooks/use-wiki-search';
import { useMotionPresence, type MotionProps } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { Kbd } from '@/components/ui/kbd';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { cn } from '@/lib/cn';
import { withSubjectParam } from '@/lib/subject-nav';
import { rememberSearch } from '@/lib/reading-navigation';
import { parseSearchSnippet } from '@/lib/search-snippet';
import { useI18n } from '@/components/i18n-provider';

interface PreviousSearch { query: string; scope: SearchScope; item: string; subject: string | null }
const PREVIOUS_SEARCH = 'weftwise:last-page-search';

function lastSearch(): PreviousSearch | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(PREVIOUS_SEARCH) ?? 'null');
    if (typeof value?.query === 'string' && typeof value?.item === 'string' &&
        (value.scope === 'all' || value.scope === 'current')) return value;
  } catch { /* 隐私模式下仍然可以搜索 */ }
  return null;
}

export function CommandPalette() {
  const open = useUIStore((s) => s.commandPaletteOpen);
  const toggle = useUIStore((s) => s.toggleCommandPalette);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !e.repeat) {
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

function PageSearch({ close, open, motion }: {
  close: () => void;
  open: boolean;
  motion: MotionProps;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const dialog = useDialogFocus(open);
  const field = useRef<HTMLInputElement>(null);
  const [previous, setPrevious] = useState<PreviousSearch | null>(null);
  const restoreItem = useRef<string | null>(null);
  const [item, setItem] = useState('');
  const subject = useUIStore(s => s.currentSubjectId);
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

  return (
    <div
      {...motion}
      data-motion="dialog"
      className="fixed inset-0 z-command flex items-start justify-center bg-overlay/35 px-3 pt-[5dvh] backdrop-blur-sm sm:pt-[14dvh]"
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('search.dialog')}
        onKeyDownCapture={(event) => {
          // cmdk 会拦截所有冒泡的回车。让关闭、范围和重试保留原生按钮行为。
          if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) event.stopPropagation();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            close();
          }
        }}
        className="w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-surface shadow-lg"
      >
        <Command value={item} onValueChange={selectItem} label={t('search.dialog')} shouldFilter={false}>
          <div className="flex h-16 items-center gap-3 px-4">
            <Search className="h-5 w-5 shrink-0 text-accent" aria-hidden />
            <Command.Input
              ref={field}
              data-initial-focus
              value={query}
              onValueChange={value => { restoreItem.current = null; setQuery(value); setItem(''); }}
              placeholder={t('search.placeholder')}
              className="min-w-0 flex-1 bg-transparent text-base text-foreground placeholder:text-foreground-tertiary focus:outline-none"
            />
            <IconButton aria-label={t('common.close')} onClick={close}><X /></IconButton>
          </div>
          <div className="flex gap-1 border-b border-border-subtle px-4 pb-3" role="group" aria-label={t('search.scope')}>
            {(['all', 'current'] as const).map((value) => (
              <button key={value} type="button" aria-pressed={scope === value}
                onClick={() => { restoreItem.current = null; setScope(value); setItem(''); field.current?.focus(); }}
                className={cn('rounded-full px-3 py-1.5 text-xs font-medium transition-colors focus-ring',
                  scope === value ? 'bg-accent-subtle text-accent-strong' : 'text-foreground-secondary hover:bg-subtle')}>
                {t(value === 'all' ? 'search.all' : 'search.current')}
              </button>
            ))}
          </div>
          <Command.List className="max-h-[min(52dvh,440px)] overflow-y-auto overscroll-contain p-2" aria-busy={isLoading}>
            {!results.length ? (
              <div role={failed ? 'alert' : 'status'} className="flex flex-col items-center gap-3 break-all px-4 py-9 text-center text-sm text-foreground-secondary">
                {!query.trim() ? t('search.hint') : isLoading ? t('search.searching')
                  : failed ? t('search.failed') : t('search.empty', { query })}
                {!query.trim() && previous && (previous.scope === 'all' || previous.subject === subject) &&
                  <button className="max-w-full truncate text-accent hover:underline" onClick={() => {
                    setQuery(previous.query);
                    setScope(previous.scope);
                    restoreItem.current = previous.item;
                    field.current?.focus();
                  }}>{t('search.resume', { query: previous.query })}</button>}
                {!!query.trim() && !failed && !isLoading && scope === 'current' &&
                  <Button intent="outline" onClick={() => { setScope('all'); field.current?.focus(); }}>{t('search.all')}</Button>}
                {failed && <Button intent="outline" onClick={() => { retry(); field.current?.focus(); }}>{t('common.retry')}</Button>}
              </div>
            ) : results.map(({ page, subjectName, subjectSlug, snippet }) => (
              <Command.Item
                key={page.subjectId + ':' + page.slug}
                value={page.subjectId + ':' + page.slug}
                onSelect={() => {
                  try {
                    sessionStorage.setItem(PREVIOUS_SEARCH, JSON.stringify({
                      query, scope, subject, item: page.subjectId + ':' + page.slug,
                    }));
                  } catch { /* 存储不可用不影响跳转 */ }
                  const handled = rememberSearch(page.subjectId, page.slug, query, snippet);
                  if (!handled) router.push(withSubjectParam('/wiki/' + page.slug, subjectSlug), { scroll: false });
                  close();
                }}
                className="flex cursor-pointer items-center gap-3 rounded-lg border-l-[3px] border-transparent px-3 py-3 text-sm aria-selected:border-accent aria-selected:bg-accent-subtle"
              >
                <FileText className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-medium">{page.title || page.slug}</span>
                    <span className="max-w-[45%] shrink-0 truncate rounded border border-border bg-surface px-1.5 py-0.5 text-xs text-foreground-secondary" title={subjectSlug}>
                      {subjectName}
                    </span>
                  </span>
                  {duplicates.has(subjectName) && (
                    <span className="mt-1 block break-all text-xs text-foreground-secondary">{subjectSlug}</span>
                  )}
                  {snippet && (
                    <span className="mt-1 line-clamp-2 break-words text-xs leading-5 text-foreground-secondary">
                      {parseSearchSnippet(snippet).map((part, index) => part.highlighted
                        ? <mark key={index} className="rounded-sm bg-accent/15 px-0.5 font-medium text-accent-strong">{part.text}</mark>
                        : <span key={index}>{part.text}</span>)}
                    </span>
                  )}
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-foreground-tertiary" aria-hidden />
              </Command.Item>
            ))}
          </Command.List>
        </Command>
        <div className="hidden items-center gap-2 border-t border-border-subtle bg-canvas px-5 py-2.5 text-xs text-foreground-tertiary sm:flex">
          <Kbd>↑</Kbd><Kbd>↓</Kbd>{t('search.move')}
          <Kbd className="ml-2">↵</Kbd>{t('search.open')}
          <Kbd className="ml-auto">Esc</Kbd>{t('common.close')}
        </div>
      </div>
    </div>
  );
}
