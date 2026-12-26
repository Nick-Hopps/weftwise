'use client';

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { useApiFetch } from '@/lib/api-fetch';
import type { ModelLogin, ModelLoginState, ModelOAuthProvider, ModelOAuthStatus } from '@/lib/contracts';

interface Props {
  provider: ModelOAuthProvider;
  label: string;
  status: ModelOAuthStatus;
  refresh: () => Promise<unknown>;
}

const states = {
  saved: 'oauthSaved', signedOut: 'signedOut', unconfigured: 'oauthSetup', expired: 'oauthExpired', error: 'error',
} as const;
const messages = {
  connected: 'success', cancelled: 'oauthCancelled', expired: 'expired', failed: 'oauthFailed',
} as const;
type Notice = typeof messages[keyof typeof messages] | 'verified' | 'oauthBusy' | 'oauthDisconnected' | 'oauthPolling';

export function OAuthActions({ provider, label, status, refresh }: Props) {
  const { t } = useI18n();
  const api = useApiFetch();
  const [login, setLogin] = useState<ModelLogin>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const id = login?.id ?? status.pending;
  const showNotice = notice === 'verified' || notice === 'success' ? status.state === 'saved'
    : notice === 'oauthDisconnected' ? !status.stored : true;
  const send = useCallback(async <T,>(action: string, id?: string): Promise<T> => {
    const response = await api('/api/settings/models', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, provider, id }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }, [api, provider]);

  useEffect(() => {
    if (!id || busy) return;
    let stopped = false;
    let retryMs = 1500;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const { state } = await send<{ state: ModelLoginState }>('oauthPoll', id);
        if (stopped) return;
        if (state === 'pending') {
          retryMs = 1500;
          setNotice(undefined);
          timer = setTimeout(poll, retryMs);
          return;
        }
        setNotice(messages[state]);
      } catch {
        if (stopped) return;
        // 网络中断时仍保留本次登录和继续授权的链接。ID 不变时 effect 不会自行重启。
        retryMs = Math.min(retryMs * 2, 15000);
        timer = setTimeout(poll, retryMs);
        setNotice('oauthPolling');
        return;
      }
      setLogin(undefined);
      void refresh();
    }
    timer = setTimeout(poll, 1200);
    return () => { stopped = true; clearTimeout(timer); };
  }, [busy, id, send, refresh]);

  async function act(action: 'oauthStart' | 'oauthCancel' | 'oauthVerify' | 'oauthDisconnect') {
    if (action === 'oauthDisconnect' && !window.confirm(t('settings.models.oauthConfirm', { name: label }))) return;
    setBusy(true);
    setNotice(undefined);
    try {
      if (action === 'oauthStart') {
        const data = await send<ModelLogin>(action);
        setLogin(data);
        window.open(data.url, '_blank', 'noopener,noreferrer');
        return;
      }
      if (action === 'oauthCancel') {
        const { state } = await send<{ state: Exclude<ModelLoginState, 'pending'> }>(action, id);
        setNotice(messages[state]);
      } else {
        await send(action);
        setNotice(action === 'oauthVerify' ? 'verified' : 'oauthDisconnected');
      }
      setLogin(undefined);
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error && error.message === 'busy' ? 'oauthBusy' : 'oauthFailed');
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2 px-3.5 pb-3 text-xs sm:pl-16">
      <span className="mr-auto text-foreground-secondary">
        {t(id ? 'settings.models.oauthWaiting' : status.state === 'error' && status.stored
          ? 'settings.models.oauthUnreadable' : `settings.models.${states[status.state]}`)}
      </span>
      {id ? (
        <>
          {login && (
            <a className="inline-flex items-center gap-1 text-accent-strong underline" href={login.url}
              target="_blank" rel="noopener noreferrer">
              {t('settings.models.continue')} <ExternalLink size={12} />
            </a>
          )}
          <Button size="sm" intent="ghost" disabled={busy} onClick={() => act('oauthCancel')}>{t('common.cancel')}</Button>
        </>
      ) : (
        <>
          {status.state === 'signedOut' && (
            <Button size="sm" loading={busy} aria-label={t('settings.models.oauthConnect', { name: label })}
              onClick={() => act('oauthStart')}>{t('settings.models.connect')}</Button>
          )}
          {status.state === 'saved' && (
            <Button size="sm" intent="outline" disabled={busy} onClick={() => act('oauthVerify')}>
              {t('settings.models.verify')}
            </Button>
          )}
          {status.stored && (
            <Button size="sm" intent="ghost" disabled={busy} onClick={() => act('oauthDisconnect')}>
              {t('settings.models.disconnect')}
            </Button>
          )}
        </>
      )}
      {notice && showNotice && (
        <p className="w-full leading-5" role="status">{t(`settings.models.${notice}`)}</p>
      )}
    </div>
  );
}
