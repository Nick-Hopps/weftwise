'use client';

import { useEffect, useLayoutEffect, useState } from 'react';
import { useMatchesMobile } from '@/hooks/use-matches-mobile';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { usePathname } from 'next/navigation';
import { useUIStore } from '@/stores/ui-store';
import { ContextPanel } from './context-panel';
import { useI18n } from '@/components/i18n-provider';

/** 窄屏阅读上下文。桌面端由 Shell 在正文旁停靠。 */
export function ContextPanelSheet() {
  const open = useUIStore((s) => s.contextPanelOpen);
  const close = useUIStore((s) => s.closeContextPanel);
  const isMobile = useMatchesMobile();
  const pathname = usePathname();

  const active = open && isMobile && pathname?.startsWith('/wiki/') === true && !pathname.startsWith('/wiki/edit/');

  return <ContextDrawer active={active} close={close} />;
}

export function ContextDrawer({ active, close }: { active: boolean; close: () => void }) {
  const { t } = useI18n();
  const subject = useUIStore((s) => s.currentSubjectId);
  const pathname = usePathname();
  const owner = JSON.stringify([subject, pathname]);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const open = active && (openedFor === null || openedFor === owner);
  // 历史跳转不会经过抽屉链接。换页的第一帧即停止挂载原会话，避免先按旧主题查新路径。
  useLayoutEffect(() => {
    if (active && !open) close();
    else setOpenedFor(open ? owner : null);
  }, [active, close, open, owner]);
  const sheetRef = useDialogFocus(open, true, close);
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  const { present, props } = useMotionPresence(open && owner);
  // 退场只保留原文所在的视觉层，禁止按新路径和旧主题组合查询。
  if (present !== owner) return null;

  return (
    <div
      {...props}
      data-motion="drawer-right"
      className="fixed inset-0 z-sheet flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={t('context.panel')}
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
        data-motion-panel
        className="relative z-10 flex h-full w-[min(92vw,420px)] max-w-full shadow-lg"
      >
        <ContextPanel variant="sheet" onClose={close} />
      </div>
    </div>
  );
}
