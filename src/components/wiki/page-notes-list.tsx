'use client';

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { SectionLabel } from '@/components/ui/panel';
import { ExplainCardControls } from './explain-card';
import { buildReadingNotes, findNoteTarget, NOTE_FLASH_CLASS, type ReadingNote } from '@/lib/reading-notes';
import type { ExplainCard, PageHighlight } from '@/lib/contracts';
import { cn } from '@/lib/cn';

const FLASH_MS = 1200;

export function PageNotesList({
  highlights,
  cards,
  detachedIds,
  body,
  containerRef,
  onCollapseAll,
  onExpandCard,
  onNavigate,
}: {
  highlights: PageHighlight[];
  cards: ExplainCard[];
  detachedIds?: ReadonlySet<string>;
  body: string;
  containerRef: RefObject<HTMLElement | null>;
  onCollapseAll: (collapsed: boolean) => Promise<void>;
  onExpandCard: (id: string) => Promise<void> | void;
  onNavigate?: () => void;
}) {
  const { t } = useI18n();
  const { anchored, unanchored } = buildReadingNotes(highlights, cards, detachedIds);
  const flashed = useRef<HTMLElement | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      flashed.current?.classList.remove(NOTE_FLASH_CLASS);
      flashed.current = null;
    },
    [],
  );

  const locate = useCallback(
    async (note: ReadingNote) => {
      onNavigate?.();
      if (note.kind === 'explain' && note.collapsed && note.status !== 'generating') {
        try {
          await onExpandCard(note.id);
        } catch {
          // 展开失败也继续滚动到卡槽，让读者看到当前状态。
        }
      }
      const container = containerRef.current;
      const target = container ? findNoteTarget(container, note, body) : null;
      if (!target) return;
      const reduced =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
      }
      if (flashed.current && flashed.current !== target) flashed.current.classList.remove(NOTE_FLASH_CLASS);
      target.classList.add(NOTE_FLASH_CLASS);
      flashed.current = target;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        target.classList.remove(NOTE_FLASH_CLASS);
        if (flashed.current === target) flashed.current = null;
        timer.current = null;
      }, FLASH_MS);
    },
    [body, containerRef, onExpandCard, onNavigate],
  );

  const renderRow = (note: ReadingNote) => {
    const section = note.section ? (
      <span className="block truncate text-[11px] text-foreground-tertiary">{note.section}</span>
    ) : null;
    if (note.kind === 'highlight') {
      return (
        <li key={'h' + note.id}>
          <button
            type="button"
            data-note-item=""
            onClick={() => void locate(note)}
            className="focus-ring flex w-full items-start gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent-subtle"
          >
            <span
              aria-hidden
              data-note-color={note.color}
              className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: `rgb(var(--color-highlight-${note.color}))` }}
            />
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 block text-[13px] text-foreground [overflow-wrap:anywhere]">
                {note.quote}
              </span>
              {section}
            </span>
          </button>
        </li>
      );
    }
    const generating = note.status === 'generating';
    const status =
      generating || note.status === 'failed' || note.collapsed
        ? [
            generating ? t('context.notes.generating') : null,
            note.status === 'failed' ? t('context.notes.failed') : null,
            note.collapsed ? t('context.notes.collapsed') : null,
          ].filter(Boolean)
        : [];
    return (
      <li key={'c' + note.id}>
        <button
          type="button"
          data-note-item=""
          onClick={() => void locate(note)}
          className="focus-ring flex w-full items-start gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent-subtle"
        >
          {generating ? (
            <Loader2 aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
          ) : (
            <Sparkles aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
          )}
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 block text-[13px] text-foreground [overflow-wrap:anywhere]">
              {note.quote}
            </span>
            {status.length > 0 && (
              <span
                className={cn(
                  'mt-0.5 block text-[11px]',
                  note.status === 'failed' ? 'text-danger' : 'text-foreground-tertiary',
                )}
              >
                {status.join(' · ')}
              </span>
            )}
            {section}
          </span>
        </button>
      </li>
    );
  };

  return (
    <div className="space-y-3">
      <ExplainCardControls cards={cards} onCollapseAll={onCollapseAll} className="mb-0" />
      {anchored.length === 0 && unanchored.length === 0 ? (
        <p className="text-xs text-foreground-tertiary">{t('context.notes.empty')}</p>
      ) : (
        <ul className="-mx-2 space-y-0.5">{anchored.map(renderRow)}</ul>
      )}
      {unanchored.length > 0 && (
        <section aria-label={t('context.notes.unanchored')} className="border-t border-border-subtle pt-3">
          <SectionLabel className="mb-1.5 px-2">{t('context.notes.unanchored')}</SectionLabel>
          <ul className="-mx-2 space-y-0.5">{unanchored.map(renderRow)}</ul>
        </section>
      )}
    </div>
  );
}
