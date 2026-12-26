'use client';

import type { ReportDraft } from './settings-rows';
import { useEffect, useId, useState } from 'react';
import {
  Box,
  Check,
  ChevronDown,
  ClipboardCheck,
  FileCog,
  Globe2,
  ImageIcon,
  ListChecks,
  LockKeyhole,
  MessagesSquare,
  NotebookPen,
  Route,
  Search,
  Wrench,
} from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';
import type {
  ModelDiscovery,
  ModelConnections,
  ModelOAuthConnections,
  ModelEdit,
  ModelSelection,
  ModelSettings,
} from '@/lib/contracts';
import { describeTask, modelTaskGroups, type ModelTaskGroup } from '@/lib/model-tasks';
import { cn } from '@/lib/cn';
import { oauthServices } from './settings-model-catalog';
import { ModelFieldIcon } from './settings-model-icon';

const modelFieldClass = 'h-10 w-full rounded-lg pl-10 pr-3 py-2 text-base sm:text-sm';

const icons = {
  reading: MessagesSquare,
  ingest: NotebookPen,
  verification: ListChecks,
  research: Globe2,
  maintenance: Wrench,
  path: Route,
  special: ImageIcon,
  evaluation: ClipboardCheck,
  other: FileCog,
};

interface Props {
  report?: ReportDraft;
  data: ModelSettings;
  status?: ModelConnections;
  oauthStatus?: ModelOAuthConnections;
  discovery?: ModelDiscovery | null;
  save: (edit: ModelEdit) => Promise<void>;
  reload: () => void;
}

export function ModelRoutes({ data: latest, status, oauthStatus, discovery, save, reload, report }: Props) {
  const { t } = useI18n();
  const idPrefix = useId();
  const [search, setSearch] = useState('');
  const [saved, setSaved] = useState('');
  const [draft, setDraft] = useState<{ task: string; snapshot: ModelSettings; selection: ModelSelection }>();
  const editingRoute = !!draft;
  useEffect(() => {
    report?.('models', editingRoute);
  }, [editingRoute, report]);
  const [busy, setBusy] = useState(false);
  const [saveError, setError] = useState<'conflict' | 'locked' | 'headers' | 'notReady' | 'defaultNotReady' | 'saveError'>();
  // 重试或网络恢复可带回另一版配置，甚至删除当前任务。编辑器始终基于打开时的版本。
  const data = draft?.snapshot ?? latest;
  const stale = data.revision !== latest.revision;
  const [expanded, setExpanded] = useState<ModelTaskGroup[]>(['reading']);
  const [detail, setDetail] = useState('');
  const profiles = new Map(data.profiles.map((p) => [p.id, p]));

  const [defaults, ...tasks] = data.routes.map((route, index) => {
    // CLI 的 default 由客户端在调用时决定，API 则可能真的有同名模型。
    const client = route.model === 'default' && profiles.get(route.profile)?.connection;
    return {
      route,
      rowId: `${idPrefix}-${index}`,
      info: describeTask(route.task, t),
      name: client ? t(`settings.models.${client}`) : route.model,
      hint: client ? t('settings.models.cliDefault') : '',
    };
  });
  const term = search.trim().toLowerCase();
  const filtered = tasks.filter(({ route, name, hint, info }) => {
    // 编辑期间搜索框被禁用。切换界面语言后仍须保留当前行和保存、取消入口。
    if (route.task === draft?.task) return true;
    return [
      route.task, route.profile, route.model, name, hint,
      info.label, info.purpose, info.example, t(`settings.models.group.${info.group}`),
    ].some((value) => value.toLowerCase().includes(term));
  });
  const selected = draft && profiles.get(draft.selection.profile);
  const account = selected?.connection;
  const oauthMissing = selected?.oauth && oauthStatus?.[selected.oauth]?.state !== 'saved';
  const defaultOAuth = profiles.get(defaults.route.profile)?.oauth;
  const defaultMissing = defaultOAuth && oauthStatus?.[defaultOAuth]?.state !== 'saved';
  const recovered = (saveError === 'notReady' && !oauthMissing) || (saveError === 'defaultNotReady' && !defaultMissing);
  const error = stale ? 'conflict' : recovered ? undefined : saveError;
  const connection = account === 'personal' || account === 'dedicated' || account === 'claude' || account === 'agy'
    ? status?.[account] : undefined;
  const executable = account === 'personal' || account === 'dedicated' ? 'codex' : account;
  const missing = executable && discovery && !discovery.installed.includes(executable);

  async function submit(selection: ModelSelection | null) {
    if (!draft || stale || busy || (selection ? oauthMissing : defaultMissing)) return;
    setBusy(true);
    setError(undefined);
    try {
      await save({ task: draft.task, revision: draft.snapshot.revision, selection });
      setSaved(draft.task);
      setDraft(undefined);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      if (code === 'notReady') setError(selection ? 'notReady' : 'defaultNotReady');
      else setError(code === 'conflict' || code === 'locked' || code === 'headers' ? code : 'saveError');
    } finally {
      setBusy(false);
    }
  }

  function row({ route: r, rowId, info, name, hint }: typeof defaults) {
    const { task, profile, model, source } = r;
    const editing = draft?.task === task;
    const isDefault = task === 'defaults';
    const title = isDefault ? t('settings.models.default') : info.label;
    const open = editing || (r.locked && detail === task);
    function toggle() {
      if (r.locked) {
        setDetail(open ? '' : task);
        return;
      }
      if (draft) return;
      setDetail('');
      setDraft({ task, snapshot: data, selection: { profile, model } });
      setError(undefined);
      setSaved('');
    }
    return (
      <div key={task}>
        <button
          type="button"
          className={cn(
            'focus-ring w-full px-3.5 py-3 text-left hover:bg-subtle/60 disabled:opacity-60',
            isDefault ? 'flex items-center gap-3' : 'model-route-row',
            open && 'bg-accent-subtle/50 disabled:opacity-100',
          )}
          disabled={!!draft}
          aria-label={t(r.locked ? 'settings.models.view' : 'settings.models.edit', {
            task: isDefault ? title : task,
          })}
          aria-expanded={open}
          aria-describedby={isDefault ? rowId : `${rowId} model-${rowId}`}
          onClick={toggle}
        >
          {isDefault && (
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-accent-fg">
              <Box size={22} />
            </span>
          )}
          <span id={rowId} className="min-w-0 flex-1">
            <span className={isDefault ? 'text-xs text-foreground-secondary' : 'text-sm font-medium'}>
              {title}
            </span>
            {saved === task && (
              <span role="status" className="ml-2 inline-flex items-center gap-1 text-xs text-accent-strong">
                <Check size={12} />
                {t('settings.models.saved')}
              </span>
            )}
            {isDefault ? (
              <span className={cn('text-sm', hint ? 'flex flex-wrap items-baseline gap-x-2' : 'block break-all')}>
                <strong>{name}</strong>
                {profile && <span className="text-balance text-xs text-foreground-secondary">{hint} · {profile}</span>}
              </span>
            ) : (
              <span className="mt-1 block text-xs leading-5 text-foreground-secondary">{info.purpose}</span>
            )}
          </span>
          {isDefault ? (
            <span className="shrink-0 rounded-md border border-border bg-surface px-3 py-1.5 text-xs">
              {t('settings.models.change')}
            </span>
          ) : (
            <>
              <span id={`model-${rowId}`} className="model-route-value">
                {name && <span className="text-[13px] font-medium [overflow-wrap:anywhere]">{name}</span>}
                <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-xs text-foreground-secondary">
                  {hint && <span>{hint}</span>}
                  <span
                    className={cn(
                      'inline-flex items-center gap-1',
                      source === 'custom' &&
                        !r.locked &&
                        'rounded bg-accent-subtle px-1.5 py-0.5 text-accent-strong',
                    )}
                  >
                    {r.locked && <LockKeyhole className="shrink-0" size={12} aria-hidden />}
                    <span>
                      {r.locked && t('settings.models.readOnly') + ' · '}
                      {t(`settings.models.${source}`)}
                    </span>
                  </span>
                </span>
              </span>
              <ChevronDown
                aria-hidden
                size={15}
                className={cn('text-foreground-tertiary', open && 'rotate-180')}
              />
            </>
          )}
        </button>
        {open && !isDefault && (
          <div className="space-y-2 bg-canvas px-4 py-3 text-xs leading-5">
            <div className="flex flex-wrap justify-between gap-1 text-foreground-secondary">
              <code>{task}</code>
              <span>{profile}</span>
            </div>
            <p>{info.example}</p>
            {r.locked && <p className="text-foreground-secondary">{t('settings.models.readonly')}</p>}
          </div>
        )}
        {editing && (
          <form
            className="space-y-3 bg-canvas px-4 pb-4 pt-2 text-xs"
            onSubmit={(event) => {
              event.preventDefault();
              void submit(draft.selection);
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="min-w-0 space-y-1">
                <span>{t('settings.models.provider')}</span>
                <span className="relative block">
                  <Select
                    className={cn(modelFieldClass, 'appearance-none pr-9')}
                    value={draft.selection.profile}
                    required
                    disabled={busy}
                    onChange={(event) => {
                      const id = event.target.value;
                      const next = profiles.get(id);
                      setDraft({
                        ...draft,
                        selection: {
                          profile: id,
                          model: id === profile ? model : next?.connection ? 'default' : (next?.models[0] ?? ''),
                        },
                      });
                      setError(undefined);
                    }}
                  >
                    <option value="" disabled>
                      {t('settings.models.choose')}
                    </option>
                    {data.profiles.map((p) => {
                      const oauth = oauthServices.find(service => service.provider === p.oauth);
                      const label = oauth ? t(oauth.name) + ' · OAuth'
                        : p.connection ? t(`settings.models.${p.connection}`) : p.provider;
                      return <option value={p.id} key={p.id}>{p.id} · {label}</option>;
                    })}
                  </Select>
                  <ModelFieldIcon provider={selected?.provider} />
                  <ChevronDown
                    aria-hidden
                    size={15}
                    className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-foreground-secondary"
                  />
                </span>
              </label>
              <label className="min-w-0 space-y-1">
                <span>{t('settings.models.model')}</span>
                <span className="relative block">
                  <Input
                    required
                    disabled={busy}
                    maxLength={256}
                    className={modelFieldClass}
                    list="model-ids"
                    value={draft.selection.model}
                    onChange={(event) => {
                      setDraft({ ...draft, selection: { ...draft.selection, model: event.target.value } });
                      setError(undefined);
                    }}
                  />
                  <ModelFieldIcon provider={selected?.provider} model={draft.selection.model} />
                </span>
                <datalist id="model-ids">
                  {selected?.models.map((id) => (
                    <option key={id} value={id} />
                  ))}
                </datalist>
              </label>
            </div>
            {account && (
              <p className="text-foreground-secondary">
                {t(account === 'pi' || account === 'opencode' ? 'settings.models.providerModel' : 'settings.models.cli')}
              </p>
            )}
            {account === 'opencode' && <p className="text-foreground-secondary">{t('settings.models.openCodeTrust')}</p>}
            {selected?.oauth && (
              <p className="text-foreground-secondary">
                {t(selected.oauth === 'google-cloud-oauth' ? 'settings.models.cloudId' : 'settings.models.oauthId')}
              </p>
            )}
            {selected?.missingKey && <p className="text-danger">{t('settings.models.keyMissing')}</p>}
            {defaultMissing && ['custom', 'partial'].includes(source) && error !== 'defaultNotReady' && (
              <p className="text-danger">{t('settings.models.defaultNotReady')}</p>
            )}
            {((oauthMissing && error !== 'notReady') || missing || (connection && ['missing', 'signedOut', 'error'].includes(connection))) && (
              <p className="text-danger">{t('settings.models.notReady')}</p>
            )}
            {error && (
              <div role="alert" className="space-x-2 text-danger">
                <span>{t(`settings.models.${error}`)}</span>
                {error === 'conflict' && (
                  <Button
                    intent="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setDraft(undefined);
                      if (!stale) reload();
                    }}
                    type="button"
                  >
                    {t('settings.models.reload')}
                  </Button>
                )}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {['custom', 'partial'].includes(source) && (
                <Button
                  type="button"
                  intent="ghost"
                  size="sm"
                  disabled={busy || stale || !!defaultMissing}
                  className="mr-auto"
                  onClick={() => submit(null)}
                >
                  {t('settings.models.useDefault')}
                </Button>
              )}
              <Button type="button" intent="outline" size="sm" disabled={busy} onClick={() => setDraft(undefined)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" size="sm" loading={busy} disabled={stale || !selected || !!oauthMissing || !draft.selection.model.trim()}>
                {t('settings.models.save')}
              </Button>
            </div>
          </form>
        )}
      </div>
    );
  }

  return (
    <section className="space-y-3">
      <Panel className="border-accent/25 bg-gradient-to-r from-accent-subtle/70 to-surface">{row(defaults)}</Panel>
      {!data.exists ? (
        <p className="text-xs text-foreground-secondary">{t('settings.models.init')}</p>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <div className="relative min-w-0 flex-1">
              <Search size={14} className="pointer-events-none absolute left-3 top-2.5 text-foreground-tertiary" />
              <Input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setDetail('');
                }}
                disabled={!!draft}
                aria-label={t('settings.models.search')}
                placeholder={t('settings.models.searchShort')}
                className="w-full pl-9 text-xs"
              />
            </div>
            <span className="shrink-0 text-xs text-foreground-secondary">
              {t('common.items', { count: filtered.length })}
            </span>
          </div>
          <div className="space-y-2">
            {(Object.keys(modelTaskGroups) as ModelTaskGroup[]).map((group) => {
              const matches = filtered.filter((item) => item.info.group === group);
              if (!matches.length) return null;
              const Icon = icons[group];
              const open = !!term || expanded.includes(group);
              return (
                <Panel key={group} className="divide-y divide-border">
                  <button
                    type="button"
                    aria-expanded={open}
                    disabled={!!term || matches.some((item) => item.route.task === draft?.task)}
                    className={cn(
                      'focus-ring flex w-full items-center gap-2.5 px-3.5 py-3 text-[13px] font-semibold hover:bg-subtle',
                      open && 'bg-canvas',
                    )}
                    onClick={() => setExpanded(open ? expanded.filter((k) => k !== group) : [...expanded, group])}
                  >
                    <Icon size={17} aria-hidden className="text-accent-strong" />
                    {t(`settings.models.group.${group}`)}
                    <span className="ml-auto text-xs font-normal text-foreground-secondary">
                      {t('common.items', { count: matches.length })}
                    </span>
                    {!term && <ChevronDown size={14} aria-hidden className={cn(open && 'rotate-180')} />}
                  </button>
                  {open && matches.map(row)}
                </Panel>
              );
            })}
          </div>
          {!filtered.length && (
            <p className="py-3 text-center text-sm text-foreground-secondary">{t('settings.models.noMatch')}</p>
          )}
          <p className="text-xs leading-5 text-foreground-secondary">
            {t('settings.models.inheritedCount', {
              count: tasks.filter(
                ({ route, info }) => !route.locked && route.source === 'inherit' && info.group !== 'other',
              ).length,
            })}{' '}
            {t('settings.models.keys')}
          </p>
        </>
      )}
    </section>
  );
}
