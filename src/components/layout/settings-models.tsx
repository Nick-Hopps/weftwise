'use client';

import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useApiFetch } from '@/lib/api-fetch';
import { settingsKey } from '@/lib/workspace-settings';
import type {
  ModelApiEdit,
  ModelEdit,
  ModelConnections,
  ModelOAuthConnections,
  ModelLogin,
  ModelLoginState,
  ModelSettings,
  ModelDiscovery,
  WorkspaceSettings,
} from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { ModelTab } from './settings-categories';
import { AutomationPanel } from './settings-forms';
import { ModelConnectionsPanel } from './settings-model-connections';
import type { WriteSettings } from './use-reading-preferences';
import { cn } from '@/lib/cn';
import type { ReportDraft } from './settings-rows';
import { ModelApis, type ApiEditor } from './settings-model-api';
import { ModelRoutes } from './settings-model-routes';

const endpoint = '/api/settings/models';
interface Props {
  report: ReportDraft;
  settings?: WorkspaceSettings;
  unavailable: boolean;
  write: WriteSettings;
  discovery?: ModelDiscovery | null;
  searchTab?: ModelTab;
}

async function result<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error((await res.json()).error);
  return res.json();
}

export function SettingsModels({ report, settings, unavailable, write, discovery, searchTab }: Props) {
  const [tab, setTab] = useState<string>(searchTab ?? 'connections');
  useEffect(() => {
    if (searchTab) setTab(searchTab);
  }, [searchTab]);

  // 三个表单独立保存，任意一份未保存时都保留整个分类。
  const [editor, setEditor] = useState<ApiEditor>();
  const [routeDirty, setRouteDirty] = useState(false);
  const [automationDirty, setAutomationDirty] = useState(false);
  const routeReport = useCallback<ReportDraft>((_, dirty) => setRouteDirty(dirty), []);
  const automationReport = useCallback<ReportDraft>((_, dirty) => setAutomationDirty(dirty), []);
  useEffect(() => {
    report('models', !!editor || routeDirty || automationDirty);
  }, [report, editor, routeDirty, automationDirty]);
  const { t } = useI18n();
  const api = useApiFetch();
  const client = useQueryClient();
  const [login, setLogin] = useState<ModelLogin>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<'success' | 'alreadyConnected' | 'authError' | 'expired' | 'busy'>();
  const account = useCallback(
    async <T,>(action: string, id?: string) =>
      result<T>(
        await api(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, id }),
        }),
      ),
    [api],
  );
  const models = useQuery({
    queryKey: ['model-settings'],
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async () => result<ModelSettings>(await api(endpoint)),
  });
  const status = useQuery({
    queryKey: ['model-connections'],
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    enabled: !!discovery?.installed.some((id) => id === 'codex' || id === 'claude' || id === 'agy'),
    queryFn: () => account<ModelConnections & { pending?: string }>('status'),
  });
  const oauth = useQuery({
    queryKey: ['model-oauth'],
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async () => result<ModelOAuthConnections>(await api(endpoint + '?view=oauth')),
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
        setMessage(
          state === 'connected'
            ? 'success'
            : state === 'expired'
              ? 'expired'
              : state === 'cancelled'
                ? undefined
                : 'authError',
        );
      } catch {
        if (stopped) return;
        setMessage('authError');
      }
      setLogin(undefined);
      void refetch();
    }
    timer = setTimeout(poll, 1200);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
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
          setMessage(
            state === 'connected'
              ? 'alreadyConnected'
              : state === 'expired'
                ? 'expired'
                : state === 'cancelled'
                  ? undefined
                  : 'authError',
          );
        } else await account(action);
        setLogin(undefined);
        await refetch();
      }
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      setMessage(code === 'busy' || code === 'expired' ? code : code === 'cancelled' ? undefined : 'authError');
      await refetch();
    } finally {
      setBusy(false);
    }
  }

  async function save(edit: ModelEdit | ModelApiEdit) {
    const updated = await result<ModelSettings>(
      await api(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(edit),
      }),
    );
    await client.cancelQueries({ queryKey: ['model-settings'] });
    client.setQueryData(['model-settings'], updated);
    if ('action' in edit) await client.invalidateQueries({ queryKey: settingsKey });
  }

  const snapshot = models.data;
  const localOnly = models.error?.message === 'local' || status.error?.message === 'local' || oauth.error?.message === 'local';
  const configError = !localOnly && models.isError && (
    <div role="alert" className="mb-3 space-y-2 text-sm text-danger">
      <p>{t('settings.models.config')}</p>
      <Button size="sm" intent="outline" disabled={models.isFetching} onClick={() => models.refetch()}>
        {t('settings.models.reload')}
      </Button>
    </div>
  );
  const restricted = (
    <p role="alert" className="text-sm">
      {t('settings.models.localOnly')}
    </p>
  );
  const state = status.data?.dedicated;
  const ready = state && !['signedOut', 'missing', 'error'].includes(state);
  const authorization = (
    <>
      {!loginId && (ready || state === 'signedOut') && (
        <Button
          size="sm"
          intent={ready ? 'outline' : 'primary'}
          loading={busy}
          disabled={status.isFetching}
          onClick={() => act(ready ? 'logout' : 'start')}
        >
          {t(ready ? 'settings.models.disconnect' : 'settings.models.connect')}
        </Button>
      )}
      {loginId && (
        <div className="flex w-full flex-wrap items-center gap-2 text-xs">
          <span role="status">{t('settings.models.waiting')}</span>
          {login && (
            <a
              className="inline-flex items-center gap-1 font-medium text-accent-strong underline"
              href={login.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('settings.models.continue')} <ExternalLink size={12} />
            </a>
          )}
          <Button size="sm" intent="ghost" disabled={busy} onClick={() => act('cancel')}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </>
  );

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className="ai-settings-tabs" aria-label={t('settings.category.models.label')}>
        <TabsTrigger value="routes">{t('settings.models.routes')}</TabsTrigger>
        <TabsTrigger value="connections">{t('settings.models.accounts')}</TabsTrigger>
        <TabsTrigger value="automation">{t('settings.category.automation.label')}</TabsTrigger>
      </TabsList>
      {(tab === 'routes' || (tab === 'connections' && !editor)) && configError}
      <TabsContent value="routes" keepMounted>
        {localOnly ? (
          restricted
        ) : models.data ? (
          <ModelRoutes
            report={routeReport}
            discovery={discovery}
            data={models.data}
            status={status.data}
            oauthStatus={oauth.isError ? undefined : oauth.data}
            reload={() => models.refetch()}
            save={async edit => {
              try { await save(edit); }
              catch (error) {
                if (error instanceof Error && error.message === 'notReady') await oauth.refetch();
                throw error;
              }
            }}
          />
        ) : models.isPending ? (
          <p role="status">{t('common.loading')}</p>
        ) : null}
      </TabsContent>
      <TabsContent value="connections" keepMounted>
        {!localOnly && models.data && (
          <ModelApis
            data={models.data}
            editor={editor}
            setEditor={setEditor}
            save={save}
            reload={async () => (await models.refetch()).isSuccess}
            reloadFailed={models.isError}
          />
        )}
        {localOnly ? (
          restricted
        ) : (
          <ModelConnectionsPanel
            discovery={discovery}
            status={status.data}
            oauthStatus={oauth.data}
            refreshOAuth={oauth.refetch}
            oauthError={oauth.isError}
            profiles={models.data?.profiles}
            onAdd={snapshot && !editor ? provider => setEditor({ provider, snapshot }) : undefined}
            authorization={authorization}
            message={
              message || status.isError ? (
                <p
                  role="status"
                  className={cn(
                    'text-xs',
                    message === 'success' || message === 'alreadyConnected' ? 'text-accent-strong' : 'text-danger',
                  )}
                >
                  {t(`settings.models.${message ?? 'authError'}`)}
                </p>
              ) : null
            }
          />
        )}
      </TabsContent>
      <TabsContent value="automation" keepMounted>
        {settings ? (
          <AutomationPanel settings={settings} write={write} report={automationReport} />
        ) : (
          !unavailable && <p role="status">{t('common.loading')}</p>
        )}
      </TabsContent>
    </Tabs>
  );
}
