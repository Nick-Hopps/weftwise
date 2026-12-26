'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { SettingsConflictError } from '@/lib/workspace-settings';
import type { CategoryId } from './settings-categories';

export function SettingRow({
  label,
  description,
  children,
  className,
  layout = 'row',
}: {
  label: string;
  description?: string;
  children: ReactNode;
  className?: string;
  layout?: 'row' | 'stack';
}) {
  return (
    <div className={cn('setting-row', layout === 'stack' && 'setting-stack', className)}>
      <div className="min-w-0">
        <span className="text-sm font-medium">{label}</span>
        {description && <p className="mt-0.5 text-xs leading-5 text-foreground-secondary">{description}</p>}
      </div>
      {children}
    </div>
  );
}

export type ReportDraft = (category: CategoryId, dirty: boolean, keepNotice?: boolean) => void;

export function SettingsForm({
  id,
  dirty,
  valid = true,
  report,
  save,
  reset,
  revertLabel,
  accountChanged = false,
  children,
}: {
  id: CategoryId;
  dirty: boolean;
  valid?: boolean;
  report: ReportDraft;
  save: () => Promise<unknown>;
  reset: () => void;
  revertLabel?: string;
  accountChanged?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<'idle' | 'saving' | 'error' | 'conflict' | 'saved'>('idle');
  const busy = state === 'saving';
  const conflict = state === 'conflict' || (accountChanged && !busy);
  const review = conflict && dirty;
  useEffect(() => {
    report(id, dirty || busy, conflict && !dirty);
  }, [report, id, dirty, busy, conflict]);
  async function commit() {
    if (!valid || !dirty || busy) return;
    setState('saving');
    try {
      await save();
      reset();
      setState('saved');
    } catch (error) {
      setState(id === 'web' && error instanceof SettingsConflictError ? 'conflict' : 'error');
    }
  }
  return (
    <div
      onChange={() => {
        if (!busy) setState('idle');
      }}
    >
      <fieldset className="min-w-0" disabled={busy}>
        {children}
      </fieldset>
      <div className="settings-savebar">
        <div className="min-w-0 flex-1 text-xs leading-5 text-foreground-secondary">
          {conflict || (state === 'error' && valid) ? (
            <p role="alert" className="text-danger">
              {t(!conflict ? 'settings.saveError' : review ? 'settings.web.accountChanged' : 'settings.web.draftDiscarded')}
            </p>
          ) : (
            <span role="status">
              {busy
                ? t('settings.autoSaving')
                : dirty
                  ? t('settings.unsaved')
                  : state === 'saved'
                    ? t('settings.autoSaved')
                    : null}
            </span>
          )}
        </div>
        {dirty && (
          <Button
            type="button"
            intent="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              reset();
              setState('idle');
            }}
          >
            {revertLabel ?? t('settings.revert')}
          </Button>
        )}
        <Button type="button" loading={busy} disabled={!valid || !dirty || busy} onClick={() => void commit()}>
          {t(review ? 'settings.web.confirmChanges' : 'settings.apply')}
        </Button>
      </div>
    </div>
  );
}

export function SettingsError({ onRetry, title }: { onRetry: () => void; title: string }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-danger">
      {title}
      <Button intent="outline" size="sm" onClick={onRetry}>
        {t('common.retry')}
      </Button>
    </div>
  );
}
