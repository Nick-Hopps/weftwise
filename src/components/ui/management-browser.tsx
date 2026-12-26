'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { isImeComposing } from '@/lib/keyboard';
import { useI18n } from '@/components/i18n-provider';
import { OverlayPortal, useOverlayMotion } from './overlay-portal';
import { IconButton } from './icon-button';

type Props<T> = {
  items: readonly T[];
  /** 从精确链接进入时同时展开窄屏详情。 */
  initialId?: string;
  identify: (item: T) => string;
  label: string;
  detailLabel: string;
  row: (item: T) => ReactNode;
  detail: (item: T) => ReactNode;
};

/** 以内容区的实际宽度判断能否放下详情，避免在手机后台挂载不可见的文档或差异请求。 */
export function ManagementBrowser<T>({
  items,
  identify,
  label,
  detailLabel,
  row,
  detail,
  initialId,
}: Props<T>) {
  const host = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [compact, setCompact] = useState<boolean | null>(null);
  const [selected, setSelected] = useState<string | null>(initialId ?? null);
  const [drawer, setDrawer] = useState<string | null>(initialId ?? null);
  const active = items.find((item) => identify(item) === selected) ?? items.at(0);
  const current = active ? identify(active) : null;

  useLayoutEffect(() => {
    const el = host.current!;
    const measure = () => setCompact((el.clientWidth || window.innerWidth) < 680);
    if (initialId && (el.clientWidth || window.innerWidth) < 680) {
      el.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true });
    }
    measure();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    resize?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      resize?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [initialId]);
  useEffect(() => {
    if (drawer && (compact === false || drawer !== current)) setDrawer(null);
    if (selected !== current) setSelected(current);
  }, [compact, drawer, current, selected]);

  return (
    <div ref={host}>
      {active && (
        <div className="management-grid" data-compact={compact !== false}>
          <ul className="management-list" aria-label={label}>
            {items.map((item, index) => {
              const id = identify(item);
              const chosen = id === current;
              return (
                <li key={id}>
                  <button
                    type="button"
                    className="management-row focus-ring"
                    tabIndex={chosen ? 0 : -1}
                    aria-current={chosen || undefined}
                    aria-controls={compact === false ? panelId : undefined}
                    aria-haspopup={compact ? 'dialog' : undefined}
                    onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true });
                      setSelected(id);
                      if (compact) setDrawer(id);
                    }}
                    onKeyDown={(event) => {
                      if (isImeComposing(event) || event.metaKey || event.altKey || event.ctrlKey) return;
                      const next =
                        event.key === 'ArrowUp'
                          ? index - 1
                          : event.key === 'ArrowDown'
                            ? index + 1
                            : event.key === 'Home'
                              ? 0
                              : event.key === 'End'
                                ? items.length - 1
                                : null;
                      if (next === null) return;
                      event.preventDefault();
                      if (!items[next]) return;
                      setSelected(identify(items[next]));
                      const button = event.currentTarget.closest('ul')?.children[next]?.querySelector('button');
                      button?.focus({ preventScroll: true });
                      button?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
                    }}
                  >
                    <span className="min-w-0 flex-1">{row(item)}</span>
                    <ChevronRight aria-hidden size={15} className="shrink-0 text-foreground-tertiary" />
                  </button>
                </li>
              );
            })}
          </ul>
          {compact === false && (
            <section
              key={current}
              className="management-detail motion-content"
              id={panelId}
              aria-label={detailLabel}
            >
              {detail(active)}
            </section>
          )}
        </div>
      )}
      <OverlayPortal>
        {compact && active && drawer === current && (
          <DetailDrawer label={detailLabel} close={() => setDrawer(null)}>
            {detail(active)}
          </DetailDrawer>
        )}
      </OverlayPortal>
    </div>
  );
}

function DetailDrawer({ label, close, children }: { label: string; close: () => void; children: ReactNode }) {
  const { t } = useI18n();
  const motion = useOverlayMotion();
  const ref = useDialogFocus(!motion?.inert, true, close);
  return (
    <div
      {...motion}
      data-motion="drawer-right"
      className="fixed inset-0 z-sheet flex justify-end bg-overlay/40 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        ref={ref}
        data-motion-panel
        className="relative flex h-full w-[min(96vw,560px)] flex-col bg-surface shadow-lg"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border-subtle px-4 py-2">
          <span className="text-sm font-semibold">{label}</span>
          <IconButton data-initial-focus className="h-11 w-11 lg:h-8 lg:w-8" aria-label={t('common.close')} onClick={close}>
            <X aria-hidden />
          </IconButton>
        </div>
        <div className="management-detail min-h-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
