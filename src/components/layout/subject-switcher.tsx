'use client';

import { useMotionPresence } from '@/hooks/use-motion-presence';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Command } from 'cmdk';
import { Check, ChevronDown, ChevronsUpDown, Plus, Settings } from 'lucide-react';
import type { SubjectListEntry } from '@/lib/contracts';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import { useSwitchSubject } from '@/hooks/use-switch-subject';
import { useUIStore } from '@/stores/ui-store';
import { SubjectBadge } from '@/components/subjects/subject-badge';
import { WeftwiseMark } from '@/components/shared/weftwise-mark';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';

export function SubjectSwitcher({ branded = false }: { branded?: boolean }) {
  const { t } = useI18n();
  const router = useRouter();
  const switchSubject = useSwitchSubject();
  const openSubjectDialog = useUIStore((s) => s.openSubjectDialog);
  const { id: currentSubjectId, name: currentName, subjects } = useSubjectDirectory();

  const [open, setOpen] = useState(false);
  const { present, props } = useMotionPresence(open);
  const [filter, setFilter] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    setFilter('');
    field.current?.focus({ preventScroll: true });
  }, [open]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // ⌘O / Ctrl+O global hotkey to toggle the popover.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!e.isComposing && !e.defaultPrevented && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleSelect = useCallback(
    (subject: SubjectListEntry) => {
      setOpen(false);
      switchSubject({ id: subject.id, slug: subject.slug });
    },
    [switchSubject],
  );

  return (
    <div ref={containerRef} className={cn("relative min-w-0", branded && "w-full")}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('subjects.switch', { name: currentName })}
        className={cn(
          'flex max-w-full items-center gap-1.5 h-10 px-2 rounded-md text-sm',
          'text-foreground hover:bg-subtle',
          branded && 'w-full gap-2 px-1.5 text-[16px] leading-6',
          'hover:bg-subtle hover:border-border-strong transition-colors focus-ring',
        )}
      >
        {branded ? <WeftwiseMark size={30} /> : <SubjectBadge subject={subjects.find((s) => s.id === currentSubjectId)} />}
        <span className={cn("truncate font-semibold", branded ? "mr-auto" : "max-w-[180px]")} title={currentName}>
          {currentName}
        </span>
        {branded ? <ChevronsUpDown className="h-4 w-4 shrink-0 text-foreground-tertiary" /> : <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-foreground-tertiary transition-transform duration-base', open && 'rotate-180')} aria-hidden />}
      </button>

      {present && (
        <div
          {...props}
          data-motion="popover"
          role="dialog"
          aria-label={t('subjects.label')}
          className={cn(
            'fixed left-3 top-header z-tooltip w-[min(320px,calc(100vw-24px))]',
            !branded && 'sm:absolute sm:left-0 sm:top-full sm:mt-1',
            'bg-surface border border-border rounded-xl shadow-lg overflow-hidden',
          )}
        >
          <Command label={t('subjects.label')} shouldFilter>
            <div className="px-4 h-12 flex items-center border-b border-border-subtle">
              <Command.Input
                ref={field}
                value={filter}
                onValueChange={setFilter}
                placeholder={t('subjects.search')}
                className="min-w-0 flex-1 bg-transparent text-base sm:text-sm text-foreground placeholder:text-foreground-tertiary focus:outline-none"
              />
            </div>
            <Command.List className="max-h-[min(55dvh,360px)] overflow-y-auto py-1">
              <Command.Empty className="px-3 py-6 text-center text-xs text-foreground-tertiary">
                {t('subjects.emptyShort')}
              </Command.Empty>
              {subjects.map((subject) => (
                <Command.Item
                  key={subject.id}
                  value={`subject ${subject.slug} ${subject.name}`}
                  onSelect={() => handleSelect(subject)}
                  className={cn(
                    'flex items-center gap-2.5 px-3 h-10 mx-1.5 rounded-md cursor-pointer',
                    'aria-selected:bg-accent-subtle text-sm text-foreground',
                  )}
                >
                  <SubjectBadge subject={subject} />
                  <span className="flex-1 min-w-0 truncate">{subject.name}</span>
                  <span className="text-[11px] text-foreground-tertiary tabular-nums">
                    {subject.pageCount}
                  </span>
                  {subject.id === currentSubjectId && (
                    <Check className="h-3.5 w-3.5 text-accent shrink-0" />
                  )}
                </Command.Item>
              ))}
              <Separator className="my-1" />
              <Command.Item
                value="action-new-subject"
                onSelect={() => {
                  setOpen(false);
                  openSubjectDialog({ mode: 'create' });
                }}
                className="flex items-center gap-2.5 px-3 h-10 mx-1.5 rounded-md cursor-pointer aria-selected:bg-subtle text-sm text-foreground-secondary"
              >
                <Plus className="h-3.5 w-3.5" />
                <span className="flex-1">{t('subjects.newEllipsis')}</span>
              </Command.Item>
              <Command.Item
                value="action-manage-subjects"
                onSelect={() => {
                  setOpen(false);
                  router.push('/subjects');
                }}
                className="flex items-center gap-2.5 px-3 h-10 mx-1.5 rounded-md cursor-pointer aria-selected:bg-subtle text-sm text-foreground-secondary"
              >
                <Settings className="h-3.5 w-3.5" />
                <span className="flex-1">{t('subjects.manage')}</span>
              </Command.Item>
            </Command.List>
          </Command>
        </div>
      )}
    </div>
  );
}
