'use client';

import { Fragment, useState, type ReactNode } from 'react';
import {
  Aperture,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  KeyRound,
  ShieldCheck,
} from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Panel } from '@/components/ui/panel';
import { Button } from '@/components/ui/button';
import type { ModelApiProvider, ModelCli, ModelConnections, ModelDiscovery, ModelOAuthConnections, ModelProfileView } from '@/lib/contracts';
import { OAuthActions } from './settings-model-oauth';
import { cn } from '@/lib/cn';
import { apiCatalog, clients, codingPlans, oauthServices, type ConnectionInfo } from './settings-model-catalog';

const tones = {
  teal: 'bg-success-bg text-success',
  blue: 'bg-info/10 text-info',
  indigo: 'bg-accent-subtle text-accent-strong',
  orange: 'bg-warning-bg text-warning',
  amber: 'bg-warning-bg text-warning',
  neutral: 'bg-subtle text-foreground',
};

function Mark({ item }: { item: Pick<ConnectionInfo, 'tone' | 'mark'> }) {
  return (
    <span
      aria-hidden
      className={cn('grid size-9 shrink-0 place-items-center rounded-lg text-sm font-semibold', tones[item.tone])}
    >
      {item.mark}
    </span>
  );
}

function Service({ item, badge, children }: { item: ConnectionInfo; badge?: string; children?: ReactNode }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        className="focus-ring flex w-full items-center gap-3 px-3.5 py-3 text-left hover:bg-subtle/50"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Mark item={item} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
            <span>{t(item.name)}</span>
            {badge && (
              <span className="rounded bg-subtle px-1.5 py-0.5 text-[11px] text-foreground-secondary">
                {badge}
              </span>
            )}
          </span>
          <span className="mt-0.5 block text-xs leading-5 text-foreground-secondary">{t(item.summary)}</span>
        </span>
        <ChevronDown
          aria-hidden
          size={15}
          className={cn('shrink-0 text-foreground-tertiary', open && 'rotate-180')}
        />
      </button>
      {open && (
        <div className="space-y-2 border-t border-border bg-canvas px-4 py-3 text-xs leading-5 text-foreground-secondary">
          <p>{t(item.help)}</p>
          {children}
          <a
            href={item.url}
            className="inline-flex items-center gap-1 text-accent-strong hover:underline"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('settings.models.official')}
            <ExternalLink aria-hidden size={12} />
          </a>
        </div>
      )}
    </div>
  );
}

function LocalPlans({ installed, status }: { installed: ModelCli[]; status?: ModelConnections }) {
  const { t } = useI18n();
  const plans = codingPlans.filter((plan) => plan.tools.some((id) => installed.includes(id)));
  return (
    <>
      <h4 className="mb-2 text-sm font-medium">{t('settings.models.localClients')}</h4>
      <Panel className="divide-y divide-border">
        {installed.map((id) => {
          const account = id === 'codex' ? 'personal' : id === 'claude' || id === 'agy' ? id : undefined;
          const supported = !!account || id === 'copilot' || id === 'pi' || id === 'qwen' || id === 'opencode';
          const state = account && status?.[account];
          const badge = state ? t(`settings.models.${state}`) : t('settings.models.installed');
          return (
            <Service
              item={clients[id]}
              badge={supported ? badge : badge + ' · ' + t('settings.models.reference')}
              key={id}
            >
              <p>{t(supported ? 'settings.models.assignCli' : 'settings.models.cliOnly')}</p>
              {id === 'opencode' && <p>{t('settings.models.openCodeTrust')}</p>}
              {account && state === 'signedOut' && (
                <code>{t(id === 'codex' ? 'settings.models.codexCommand'
                  : id === 'agy' ? 'settings.models.agyCommand' : 'settings.models.claudeCommand')}</code>
              )}
            </Service>
          );
        })}
      </Panel>
      {plans.length > 0 && (
        <>
          <h4 className="mb-1 mt-5 text-sm font-medium">{t('settings.models.plans')}</h4>
          <p className="mb-3 text-xs leading-5 text-foreground-secondary">{t('settings.models.planHint')}</p>
          <Panel className="divide-y divide-border">
            {plans.map(({ info, tools }) => (
              <Service key={info.name} item={info}>
                <p>
                  {t('settings.models.tools')} ·{' '}
                  {tools
                    .filter((id) => installed.includes(id))
                    .map((id) => t(clients[id].name))
                    .join(' / ')}
                </p>
              </Service>
            ))}
          </Panel>
        </>
      )}
    </>
  );
}

type CatalogProps = { profiles?: ModelProfileView[]; onAdd?: (provider: ModelApiProvider) => void };

function MeteredApis({ profiles, onAdd }: CatalogProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const [more, setMore] = useState(false);
  const [selected, setSelected] = useState<string>();
  return (
    <section className="mt-5 border-t border-border pt-4">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="focus-ring flex min-h-8 w-full items-center gap-2 text-sm font-semibold"
      >
        <KeyRound size={16} aria-hidden />
        {t('settings.models.apiTitle')}
        <span className="ml-auto text-xs font-normal text-foreground-secondary">
          {t('common.items', { count: apiCatalog.length })}
        </span>
        <ChevronDown size={15} aria-hidden className={cn(open && 'rotate-180')} />
      </button>
      <p className="mb-3 text-xs leading-5 text-foreground-secondary">{t('settings.models.apiBilling')}</p>
      {open && (
        <>
          <div className="model-api-grid">
            {(more ? apiCatalog : apiCatalog.slice(0, 8)).map((item) => {
              const active = selected === item.name;
              const compatible = item.provider === 'openai-compatible';
              const matches = profiles?.filter((p) => p.provider === item.provider) ?? [];
              // 兼容配置没有可信的服务商标识，不能只凭 profile 名给某一家打勾。
              const configured = !compatible && matches.some((p) => !p.missingKey);
              return (
                <Fragment key={item.name}>
                  <button
                    type="button"
                    aria-expanded={active}
                    onClick={() => setSelected(active ? undefined : item.name)}
                    className={cn(
                      'focus-ring flex min-w-0 items-center gap-2.5 rounded-lg border p-2.5 text-left',
                      active ? 'border-accent bg-accent-subtle' : 'border-border hover:bg-subtle/60',
                    )}
                  >
                    <Mark item={item} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium">{t(item.name)}</span>
                      <span className="block text-xs text-foreground-secondary">{t(item.summary)}</span>
                    </span>
                    {configured ? (
                      <CheckCircle2
                        aria-label={t('settings.models.apiConfigured')}
                        size={15}
                        className="shrink-0 text-success"
                      />
                    ) : (
                      <ChevronRight size={14} aria-hidden className="shrink-0 text-foreground-tertiary" />
                    )}
                  </button>
                  {active && (
                    <div className="col-span-full space-y-2 rounded-lg border border-border bg-canvas p-3 text-xs leading-5">
                      <strong>
                        {t(item.name)} · {t('settings.models.apiTitle')}
                      </strong>
                      <p>{t('settings.models.apiHelp', { provider: item.provider })}</p>
                      {compatible && <p>{t('settings.models.compatibleHelp')}</p>}
                      {onAdd && (
                        <div>
                          <Button type="button" size="sm" intent="outline" onClick={() => onAdd(item.provider)}>
                            {t('settings.models.addApi')}
                          </Button>
                        </div>
                      )}
                      {item.url && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-accent-strong hover:underline"
                        >
                          {t('settings.models.official')}
                          <ExternalLink aria-hidden size={12} />
                        </a>
                      )}
                      {profiles &&
                        (matches.length ? (
                          <p>
                            {t(compatible ? 'settings.models.compatibleProfiles' : 'settings.models.apiProfiles')}
                          </p>
                        ) : (
                          <p className="text-foreground-secondary">{t('settings.models.none')}</p>
                        ))}
                      {matches.map((profile) => (
                        <div className="break-all font-mono" key={profile.id}>
                          {profile.id} ·{' '}
                          {t(profile.missingKey ? 'settings.models.keyMissing' : 'settings.models.apiConfigured')}
                        </div>
                      ))}
                    </div>
                  )}
                </Fragment>
              );
            })}
          </div>
          <Button
            intent="ghost"
            size="sm"
            className="mt-2 text-accent-strong"
            aria-expanded={more}
            onClick={() => {
              setMore(!more);
              setSelected(undefined);
            }}
          >
            {more ? t('settings.models.apiLess') : t('settings.models.apiMore', { count: apiCatalog.length })}
            <ChevronDown size={14} aria-hidden className={cn(more && 'rotate-180')} />
          </Button>
        </>
      )}
    </section>
  );
}

type Props = CatalogProps & {
  discovery?: ModelDiscovery | null;
  status?: ModelConnections;
  oauthStatus?: ModelOAuthConnections;
  oauthError: boolean;
  refreshOAuth: () => Promise<unknown>;
  authorization: ReactNode;
  message: ReactNode;
};

export function ModelConnectionsPanel({ discovery, status, profiles, onAdd, authorization, message, oauthStatus, oauthError, refreshOAuth }: Props) {
  const { t } = useI18n();
  const [method, setMethod] = useState('oauth');
  const installed = discovery?.installed ?? [];
  const codex = installed.includes('codex');
  const label =
    discovery === undefined
      ? t('settings.models.scanning')
      : !discovery
        ? t('settings.models.scanFailed')
        : installed.length
          ? t('settings.models.found', { count: installed.length })
          : t('settings.models.noCli');
  const oauth = (
    <Panel className="divide-y divide-border">
      <div className="flex flex-wrap items-center gap-3 px-3.5 py-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-success-bg text-success">
          <Aperture aria-hidden size={21} />
        </span>
        <div className="min-w-0 flex-1 basis-40">
          <span className="text-sm font-medium">{t('settings.models.chatgpt')}</span>
          {codex && (
            <span className="ml-2 rounded bg-subtle px-1.5 py-0.5 text-xs text-foreground-secondary">
              {status ? t(`settings.models.${status.dedicated}`) : t('settings.models.dedicated')}
            </span>
          )}
          <p className="mt-1 text-xs leading-5 text-foreground-secondary">
            {t(codex || !discovery ? 'settings.models.oauthCodex' : 'settings.models.localMissing')}
          </p>
        </div>
        {codex && authorization}
        {message && <div className="w-full">{message}</div>}
      </div>
      {oauthError && (
        <div className="flex items-center gap-3 p-3 text-xs text-danger" role="alert">
          {t('settings.models.error')}
          <Button size="sm" intent="outline" onClick={() => refreshOAuth()}>{t('settings.models.reload')}</Button>
        </div>
      )}
      {oauthServices.map(item => {
        const status = oauthStatus?.[item.provider];
        return (
          <div key={item.provider}>
            <Service item={item} badge={t(item.billing)}>
              {item.provider !== 'openrouter-oauth' && (
                <>
                  <p>{t(item.provider === 'google-cloud-oauth' ? 'settings.models.cloudSetup' : 'settings.models.hfSetup')}</p>
                  {status && <p>{t('settings.models.redirectUri')} <code className="break-all">{status.callback}</code></p>}
                </>
              )}
              <p>{t('settings.models.oauthUsage')}</p>
            </Service>
            {status && (
              <OAuthActions provider={item.provider} label={t(item.name)} status={status} refresh={refreshOAuth} />
            )}
          </div>
        );
      })}
    </Panel>
  );
  return (
    <>
      <Tabs value={installed.length ? method : 'oauth'} onValueChange={setMethod}>
        {installed.length > 0 ? (
          <TabsList aria-label={t('settings.models.methods')}>
            <TabsTrigger value="oauth">{t('settings.models.oauth')}</TabsTrigger>
            <TabsTrigger value="local">{t('settings.models.subscriptionTab')}</TabsTrigger>
          </TabsList>
        ) : (
          <h4 className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck size={16} aria-hidden />
            {t('settings.models.oauth')}
          </h4>
        )}
        <p aria-live="polite" className="my-3 text-xs leading-5 text-foreground-secondary">
          {label}
        </p>
        {/* 探测结果可能晚于用户发起授权。保持同一面板实例，避免丢失链接或中断轮询。 */}
        <TabsContent value="oauth" keepMounted {...(!installed.length && { role: undefined, 'aria-labelledby': undefined })}>
          {oauth}
        </TabsContent>
        {installed.length > 0 && (
          <TabsContent value="local">
            <LocalPlans installed={installed} status={status} />
          </TabsContent>
        )}
      </Tabs>
      <MeteredApis profiles={profiles} onAdd={onAdd} />
    </>
  );
}
