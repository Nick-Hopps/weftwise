'use client';

import { useEffect } from 'react';
import { useMatchesMobile } from '@/hooks/use-matches-mobile';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { usePathname } from 'next/navigation';
import { useUIStore } from '@/stores/ui-store';
import { ContextPanel } from './context-panel';
import { useI18n } from '@/components/i18n-provider';

/** 窄屏阅读上下文。桌面端由 Shell 在正文旁停靠。 */
export function ContextPanelSheet() {
  const { t } = useI18n();
  const open = useUIStore((s) => s.contextPanelOpen);
  const close = useUIStore((s) => s.closeContextPanel);
  const isMobile = useMatchesMobile();
  const pathname = usePathname();

  const active = open && isMobile && pathname?.startsWith('/wiki/') === true;

  const sheetRef = useDialogFocus(active);
  useEffect(() => {
    if (!active) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [active]);

  if (!active) return null;

  return (
    <div
      className="lg:hidden fixed inset-0 z-sheet flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={t('context.panel')}
      onKeyDown={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        type="button"
        aria-label={t('context.close')}
        className="absolute inset-0 bg-overlay/40 backdrop-blur-sm"
        onClick={close}
        tabIndex={-1}
      />
      <div
        ref={sheetRef}
        className="relative z-10 flex h-full w-[min(92vw,420px)] max-w-full shadow-lg animate-slide-in-right"
      >
        <ContextPanel variant="sheet" />
      </div>
    </div>
  );
}
