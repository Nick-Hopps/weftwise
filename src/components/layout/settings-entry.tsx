'use client';

import { X } from 'lucide-react';
import { useRef, type RefObject } from 'react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useDialogFocus, type DialogFocusSession } from '@/hooks/use-dialog-focus';
import { useOnDemandComponent } from '@/hooks/use-on-demand-component';
import { useUIStore } from '@/stores/ui-store';

const loadSettings = () => import('./settings-dialog').then((m) => m.SettingsDialog);

export function SettingsEntry() {
  const open = useUIStore((s) => s.settingsDialogOpen);
  const focusSession = useRef<DialogFocusSession | null>(null);
  const { Component, failed, retry } = useOnDemandComponent(open, loadSettings);
  // 首次打开以后交由原弹窗维护退场和未完成的保存，关闭后仍能显示保存错误。
  if (Component) return <Component focusSession={focusSession} />;
  return open ? <SettingsPending failed={failed} retry={retry} focusSession={focusSession} /> : null;
}

function SettingsPending({ failed, retry, focusSession }: {
  failed: boolean;
  retry: () => void;
  focusSession: RefObject<DialogFocusSession | null>;
}) {
  const { t } = useI18n();
  const close = useUIStore((s) => s.closeSettingsDialog);
  const ref = useDialogFocus(true, true, close, focusSession);
  return (
    <div
      className="fixed inset-0 z-command grid place-items-center bg-overlay/40 p-2 sm:p-5"
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div ref={ref} className="settings-window" role="dialog" aria-modal="true" aria-label={t('settings.title')}>
        <header className="flex h-[54px] shrink-0 items-center justify-between border-b border-border pl-5 pr-3">
          <h2 className="text-base font-semibold">{t('settings.title')}</h2>
          <IconButton data-initial-focus aria-label={t('settings.close')} onClick={close}><X /></IconButton>
        </header>
        {failed ? (
          <div role="alert" className="m-auto flex items-center gap-3 text-sm text-danger">
            {t('settings.loadError')}
            <Button intent="outline" onClick={retry}>{t('common.retry')}</Button>
          </div>
        ) : (
          <p role="status" className="m-auto text-sm text-foreground-secondary">{t('common.loading')}</p>
        )}
      </div>
    </div>
  );
}
