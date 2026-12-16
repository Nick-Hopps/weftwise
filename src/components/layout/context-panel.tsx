'use client';

import { X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useUIStore } from '@/stores/ui-store';
import { IconButton } from '@/components/ui/icon-button';
import { cn } from '@/lib/cn';
import { wikiSlugFromPath } from '@/lib/route-params';
import { ContextPanelContextTab } from './context-panel-context-tab';
import { useI18n } from '@/components/i18n-provider';

interface ContextPanelProps {
  variant?: 'docked' | 'sheet';
  onClose?: () => void;
}

/** 页面 Context 保持为检查器；Ask AI 使用独立悬浮工作面。 */
export function ContextPanel({ variant = 'docked', onClose }: ContextPanelProps) {
  const { t } = useI18n();
  const closeMobile = useUIStore((state) => state.closeContextPanel);
  const closeContextPanel = onClose ?? closeMobile;
  const pathname = usePathname();
  const slug = wikiSlugFromPath(pathname);

  return (
    <aside
      className={cn(
        'flex h-full w-full min-w-0 flex-col bg-surface',
        variant === 'docked' && 'border-l border-border',
      )}
      aria-label={t('context.panel')}
      onClick={(event) => {
        if (variant !== 'sheet' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (event.target instanceof Element && event.target.closest('a[href]')) closeContextPanel();
      }}
    >
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border-subtle px-5">
        <p className="text-sm font-semibold text-foreground">
          {t('nav.context')}
        </p>
        <IconButton data-initial-focus size="base" aria-label={t('context.close')} onClick={closeContextPanel}>
          <X />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 [overflow-wrap:anywhere]">
        <ContextPanelContextTab slug={slug} onNavigate={variant === 'sheet' ? closeContextPanel : undefined} />
      </div>
    </aside>
  );
}
