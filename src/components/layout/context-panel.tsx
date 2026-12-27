'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useUIStore } from '@/stores/ui-store';
import { IconButton } from '@/components/ui/icon-button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/cn';
import { wikiSlugFromPath } from '@/lib/route-params';
import { ContextPanelContextTab } from './context-panel-context-tab';
import { useReadingDock } from './reading-dock';
import { useI18n } from '@/components/i18n-provider';

interface ContextPanelProps {
  pageReady?: boolean;
  variant?: 'docked' | 'sheet';
  onClose?: () => void;
  activeTab?: string;
  onTabChange?: (tab: string) => void;
}

export function ContextPanel({ pageReady = true, variant = 'docked', onClose, activeTab, onTabChange }: ContextPanelProps) {
  const { t } = useI18n();
  const closeMobile = useUIStore((state) => state.closeContextPanel);
  const close = onClose ?? closeMobile;
  const slug = wikiSlugFromPath(usePathname());
  const [tab, setTab] = useState('outline');
  const outline = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  const dock = useReadingDock();
  const setSlots = dock?.setSlots;
  const setNotesSlot = dock?.setNotesSlot;
  const notesCount = dock?.notesCount ?? 0;
  const closeRef = useRef(close);
  useLayoutEffect(() => {
    closeRef.current = close;
  }, [close]);

  useLayoutEffect(() => {
    if (!setSlots || !outline.current || !progress.current) return;
    const target = {
      outline: outline.current,
      progress: progress.current,
      onNavigate: variant === 'sheet' ? () => closeRef.current() : undefined,
    };
    setSlots(target);
    return () => setSlots((current) => (current === target ? null : current));
  }, [setSlots, variant]);

  return (
    <aside
      className={cn(
        'flex h-full w-full min-w-0 flex-col bg-surface',
        variant === 'docked' && 'border-l border-border',
      )}
      aria-label={t('context.panel')}
      onClick={(event) => {
        if (variant !== 'sheet' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (event.target instanceof Element && event.target.closest('a[href]')) close();
      }}
    >
      <Tabs value={activeTab ?? tab} onValueChange={onTabChange ?? setTab} className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-1 px-2 py-2 lg:gap-2 lg:px-4 lg:pb-2 lg:pt-5">
          <TabsList aria-label={t('context.panel')} className="h-[50px] min-w-0 flex-1 bg-canvas p-[3px] lg:h-9">
            {(['outline', 'notes', 'related', 'info'] as const).map((key) => (
              <TabsTrigger
                key={key}
                value={key}
                data-initial-focus={variant === 'sheet' && key === (activeTab ?? tab) ? '' : undefined}
                className="h-full min-w-0 flex-1 gap-0.5 px-0.5 text-[11px] data-[state=active]:text-accent-strong sm:text-xs"
              >
                {t(`context.${key}`)}
                {key === 'notes' && notesCount > 0 && (
                  <span className="tabular-nums text-foreground-tertiary"> {notesCount}</span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
          <IconButton size="sm" className="h-11 w-11 shrink-0 lg:h-7 lg:w-7" aria-label={t('context.close')} onClick={close}>
            <X />
          </IconButton>
        </header>
        <TabsContent
          value="outline"
          keepMounted
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4"
        >
          <div ref={outline} />
        </TabsContent>
        <TabsContent
          value="notes"
          keepMounted
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4"
        >
          <div ref={setNotesSlot} />
        </TabsContent>
        <TabsContent value="related" className="min-h-0 flex-1 [overflow-wrap:anywhere]">
          {pageReady && <ContextPanelContextTab
            slug={slug}
            view="related"
            onNavigate={variant === 'sheet' ? close : undefined}
          />}
        </TabsContent>
        <TabsContent value="info" className="min-h-0 flex-1 [overflow-wrap:anywhere]">
          {pageReady && <ContextPanelContextTab
            slug={slug}
            view="info"
            onNavigate={variant === 'sheet' ? close : undefined}
          />}
        </TabsContent>
      </Tabs>
      <div ref={progress} className="shrink-0 empty:hidden" />
    </aside>
  );
}
