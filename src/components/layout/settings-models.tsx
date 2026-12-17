'use client';

import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, KeyRound, RefreshCw, SquareTerminal, Terminal } from 'lucide-react';
import { useApiFetch } from '@/lib/api-fetch';
import type { ModelConnections, ModelLogin, ModelLoginState, ModelSettings } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { Panel, SectionLabel } from '@/components/ui/panel';
import { cn } from '@/lib/cn';
import type { ReportDraft } from './settings-rows';
import { ModelRoutes } from './settings-model-routes';

const endpoint = '/api/settings/models';
const accounts = [
  { id: 'dedicated', icon: KeyRound, help: 'isolated' },
  { id: 'personal', icon: Terminal, help: 'local' },
  { id: 'claude', icon: SquareTerminal, help: 'claudeHelp' },
] as const;

async function result<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error((await res.json()).error);
  return res.json();
}

export function SettingsModels({report}:{report?:ReportDraft}) {
  const { t } = useI18n();
  const api = useApiFetch();
  const client = useQueryClient();
  const [login, setLogin] = useState<ModelLogin>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<'success' | 'alreadyConnected' | 'authError' | 'expired' | 'busy'>();
  const account = useCallback(async <T,>(action: string, id?: string) => result<T>(await api(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, id }),
  })), [api]);
  const models = useQuery({
    queryKey: ['model-settings'], retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async () => result<ModelSettings>(await api(endpoint)),
  });
  const status = useQuery({
    queryKey: ['model-connections'], retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: () => account<ModelConnections & { pending?: string }>('status'),
  });
  const { refetch } = status;
  const loginId = login?.id ?? status.data?.pending;
  useEffect(() => {
    if (!loginId || busy) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const { state } = await account<{ state: ModelLoginState }>('poll', loginId);
        if (stopped) return;
        if (state === 'pending') {
          timer = setTimeout(poll, 1500);
          return;
        }
        setMessage(state === 'connected' ? 'success' : state === 'expired' ? 'expired'
          : state === 'cancelled' ? undefined : 'authError');
      } catch {
        if (stopped) return;
        setMessage('authError');
      }
      setLogin(undefined);
      void refetch();
    }
    timer = setTimeout(poll, 1200);
    return () => { stopped = true; clearTimeout(timer); };
  }, [account, busy, loginId, refetch]);

  async function act(action: 'start' | 'cancel' | 'logout') {
    if (action === 'logout' && !window.confirm(t('settings.models.confirm'))) return;
    setBusy(true);
    setMessage(undefined);
    try {
      if (action === 'start') {
        const data = await account<ModelLogin>('start');
        setLogin(data);
        window.open(data.url, '_blank', 'noopener,noreferrer');
      } else {
        if (action === 'cancel') {
          const { state } = await account<{ state: ModelLoginState }>(action, loginId);
          setMessage(state === 'connected' ? 'alreadyConnected' : state === 'expired' ? 'expired'
            : state === 'cancelled' ? undefined : 'authError');
        } else await account(action);
        setLogin(undefined);
        await refetch();
      }
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      setMessage(code === 'busy' || code === 'expired' ? code : code === 'cancelled' ? undefined : 'authError');
      await refetch();
    } finally { setBusy(false); }
  }

  if (models.error?.message === 'local' || status.error?.message === 'local') {
    return <p role="alert" className="text-sm">{t('settings.models.localOnly')}</p>;
  }

  return (
    <>
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <SectionLabel>{t('settings.models.accounts')}</SectionLabel>
          <Button intent="ghost" size="sm" disabled={busy || status.isFetching}
            onClick={() => { setMessage(undefined); void refetch(); }}>
            <RefreshCw className={cn('h-3.5 w-3.5', status.isFetching && 'animate-spin')} />
            {t('settings.models.refresh')}
          </Button>
        </div>
        <Panel className="divide-y divide-border">
          {accounts.map(({ id, icon: Icon, help }) => {
            const state = status.data?.[id];
            const ready = state && !['signedOut', 'missing', 'error'].includes(state);
            return (
              <div key={id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                <div className="hidden rounded-md bg-subtle p-2 text-foreground-secondary sm:block"><Icon size={16} /></div>
                <div className="min-w-0 flex-1 basis-48">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-sm font-medium">{t(`settings.models.${id}`)}</span>
                    <span className={cn('flex items-center gap-1.5 text-xs', ready ? 'text-accent-strong' : 'text-foreground-tertiary')}>
                      <span className="h-1.5 w-1.5 rounded-full bg-current" />
                      {state ? t(`settings.models.${state}`) : t(status.isFetching ? 'common.loading' : 'common.unavailable')}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-foreground-secondary">{t(`settings.models.${help}`)}</p>
                  {id === 'claude' && <code className="mt-1 inline-block rounded-sm bg-subtle px-1.5 text-xs">{t('settings.models.claudeCommand')}</code>}
                  {id === 'personal' && state === 'signedOut' && <code className="text-xs">{t('settings.models.codexCommand')}</code>}
                </div>
                {id === 'dedicated' && !loginId && (ready || state === 'signedOut') && (
                  <Button size="sm" intent={ready ? 'outline' : 'primary'} loading={busy} disabled={status.isFetching}
                    onClick={() => act(ready ? 'logout' : 'start')}>
                    {t(ready ? 'settings.models.disconnect' : 'settings.models.connect')}
                  </Button>
                )}
                {id === 'dedicated' && loginId && (
                  <div className="flex w-full flex-wrap items-center gap-2 text-xs">
                    <span role="status">{t('settings.models.waiting')}</span>
                    {login && <a className="inline-flex items-center gap-1 font-medium text-accent-strong underline"
                      href={login.url} target="_blank" rel="noopener noreferrer">
                      {t('settings.models.continue')} <ExternalLink size={12} />
                    </a>}
                    <Button size="sm" intent="ghost" disabled={busy} onClick={() => act('cancel')}>{t('common.cancel')}</Button>
                  </div>
                )}
              </div>
            );
          })}
        </Panel>
        {(message || status.isError) && (
          <p role="status" className={cn('text-xs', message === 'success' || message === 'alreadyConnected' ? 'text-accent-strong' : 'text-danger')}>
            {t(`settings.models.${message ?? 'authError'}`)}
          </p>
        )}
      </section>
      {models.isError ? (
        <div role="alert" className="space-y-2 text-sm">
          <p>{t('settings.models.config')}</p>
          <Button size="sm" intent="outline" onClick={() => models.refetch()}>{t('settings.models.reload')}</Button>
        </div>
      ) : models.data ? (
        <ModelRoutes report={report} data={models.data} status={status.data} reload={() => models.refetch()}
          save={async edit => {
            const updated = await result<ModelSettings>(await api(endpoint, {
              method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(edit),
            }));
            client.setQueryData(['model-settings'], updated);
          }} />
      ) : <p role="status">{t('common.loading')}</p>}
    </>
  );
}
