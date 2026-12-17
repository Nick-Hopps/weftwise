'use client';

import { Keyboard, X } from 'lucide-react';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { workspaceKeys } from '@/lib/workspace-shortcuts';
import { useUIStore } from '@/stores/ui-store';
import { useI18n } from '@/components/i18n-provider';
import { IconButton } from '@/components/ui/icon-button';
import { Kbd } from '@/components/ui/kbd';
import { OverlayPortal, useOverlayMotion } from '@/components/ui/overlay-portal';

export function ShortcutsDialog() {
  const open = useUIStore((s) => s.shortcutsDialogOpen);
  return <OverlayPortal>{open && <Guide />}</OverlayPortal>;
}

const sections = { workspace: 'nav.tools', reading: 'keys.reading', editor: 'keys.editor' } as const;

function Guide() {
  const { t } = useI18n();
  const { key } = useShortcuts();
  const setOpen = useUIStore((s) => s.setShortcutsDialogOpen);
  const motion = useOverlayMotion();
  const close = () => setOpen(false);
  const ref = useDialogFocus(!motion?.inert, true, close);
  const bindings = workspaceKeys.map((id) => ({ id, ...key(id) }));
  return (
    <div
      {...motion}
      data-motion="dialog"
      className="fixed inset-0 z-command grid place-items-center bg-overlay/40 px-3 backdrop-blur-sm"
      onClick={(event) => {
        if (event.currentTarget === event.target) close();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="keys-title"
        data-shortcuts=""
        className="flex max-h-[90dvh] w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-lg"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-border-subtle px-5 py-3.5 sm:px-6">
          <Keyboard size={21} className="text-accent-strong" aria-hidden />
          <h2 className="flex-1 text-lg font-semibold" id="keys-title">
            {t('settings.shortcuts')}
          </h2>
          <IconButton data-initial-focus aria-label={t('common.close')} onClick={close}>
            <X />
          </IconButton>
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6" tabIndex={0}>
          {Object.entries(sections).map(([id, name]) => (
            <section key={id}>
              <h3 className="mb-1 text-xs font-medium text-foreground-tertiary">{t(name)}</h3>
              <dl className="divide-y divide-border-subtle">
                {bindings
                  .filter((row) => row.section === id)
                  .map((row) => (
                    <div key={row.id} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                      <dt>{t(row.label)}</dt>
                      <dd>
                        <Kbd className="h-6 min-w-11 whitespace-nowrap px-2 text-[13px] tracking-wide">{row.display}</Kbd>
                      </dd>
                    </div>
                  ))}
              </dl>
            </section>
          ))}
          <p className="rounded-lg bg-canvas px-3 py-2.5 text-xs leading-relaxed text-foreground-secondary">
            {t('keys.hint')}
          </p>
        </div>
      </div>
    </div>
  );
}
