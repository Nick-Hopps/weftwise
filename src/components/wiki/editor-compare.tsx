'use client';

import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useOverlayMotion } from '@/components/ui/overlay-portal';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { comparisonLines, mergeNonOverlapping } from './editor-state';

export function EditorCompare({
  base,
  mine,
  latest,
  close,
  review,
  takeLatest,
}: {
  base: string;
  mine: string;
  latest: string;
  close: () => void;
  review: (value: string) => void;
  takeLatest: () => void;
}) {
  const { t } = useI18n();
  const motion = useOverlayMotion();
  const ref = useDialogFocus(!motion?.inert, true, close);
  const [full, setFull] = useState(false);
  const merged = useMemo(() => mergeNonOverlapping(base, mine, latest), [base, mine, latest]);
  const rows = useMemo(() => comparisonLines(mine, latest), [mine, latest]);
  const column = (value: string, local: boolean) => {
    return (
      <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-canvas">
        <h3 className="border-b border-border bg-surface px-4 py-2.5 text-sm font-semibold">
          {t(local ? 'edit.mine' : 'edit.latest')}
        </h3>
        <pre
          tabIndex={0}
          className="focus-ring min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words py-3 font-mono text-[13px] leading-6 [overflow-wrap:anywhere]"
        >
          {full || !rows ? (
            <span className="block px-4">{value}</span>
          ) : (
            rows.map((row, index) => {
              if (row.omitted)
                return (
                  <span
                    key={index}
                    className="my-1 block border-y border-dashed border-border py-1 text-center font-sans text-xs text-foreground-tertiary"
                  >
                    {t('edit.skippedLines', { count: row.omitted })}
                  </span>
                );
              const text = local ? row.local : row.remote;
              if (!row.changed || text === undefined)
                return (
                  <span key={index} className="block min-h-6 px-4 text-foreground-secondary">
                    {text}
                  </span>
                );
              return (
                <mark
                  key={index}
                  className={
                    'block min-h-6 border-l-2 px-3.5 text-foreground ' +
                    (local ? 'border-warning bg-warning/10' : 'border-success bg-success/10')
                  }
                >
                  {text}
                </mark>
              );
            })
          )}
        </pre>
      </section>
    );
  };
  return (
    <div
      {...motion}
      data-motion="dialog"
      className="fixed inset-0 z-command grid place-items-center bg-overlay/35 p-3 max-lg:grid-rows-[minmax(0,1fr)] sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        data-motion-panel
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={t('edit.version')}
        className="editor-compare flex max-h-[92dvh] w-full max-w-5xl min-w-0 flex-col gap-4 rounded-xl border border-border bg-surface p-4 shadow-lg sm:p-6"
      >
        <header className="flex items-center gap-2">
          <h2 className="mr-auto text-lg font-semibold">{t('edit.version')}</h2>
          {rows && (
            <Button size="sm" intent="ghost" onClick={() => setFull(!full)}>
              {t(full ? 'edit.changes' : 'edit.full')}
            </Button>
          )}
          <IconButton aria-label={t('common.close')} onClick={close}>
            <X />
          </IconButton>
        </header>
        <p className="text-sm text-foreground-secondary">
          {t(merged === null ? 'edit.manual' : 'edit.explain')} {!rows && t('edit.longComparison')}
        </p>
        <div className="grid h-[min(48dvh,440px)] min-h-0 grid-rows-2 gap-3 max-md:min-h-60 md:grid-cols-2 md:grid-rows-1 md:max-lg:min-h-32">
          {column(mine, true)}
          {column(latest, false)}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button data-initial-focus intent="ghost" onClick={close}>
            {t('edit.keep')}
          </Button>
          <Button
            intent="outline"
            onClick={() => {
              if (window.confirm(t('edit.confirmLatest'))) takeLatest();
            }}
          >
            {t('edit.take')}
          </Button>
          <Button onClick={() => review(merged ?? mine)}>
            {t(merged === null ? 'edit.rebase' : 'edit.merge')}
          </Button>
        </div>
      </div>
    </div>
  );
}
