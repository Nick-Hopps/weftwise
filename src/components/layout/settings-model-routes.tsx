'use client';

import type { ReportDraft } from './settings-rows';
import { useEffect, useState } from 'react';
import { Check, LockKeyhole, Pencil, Search } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Panel, SectionLabel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';
import type { ModelConnections, ModelEdit, ModelRouteView, ModelSelection, ModelSettings } from '@/lib/contracts';

interface Props {
  report?: ReportDraft;
  data: ModelSettings;
  status?: ModelConnections;
  save: (edit: ModelEdit) => Promise<void>;
  reload: () => void;
}

export function ModelRoutes({ data, status, save, reload, report }: Props) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [saved, setSaved] = useState('');
  const [draft, setDraft] = useState<{ task: string; revision: string; selection: ModelSelection }>();
  const editingRoute = !!draft;
  useEffect(() => { report?.('models', editingRoute); }, [editingRoute, report]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'conflict' | 'locked' | 'headers' | 'saveError'>();
  const [defaults, ...tasks] = data.routes;
  const filtered = tasks.filter(row => [row.task, row.profile, row.model]
    .some(value => value.toLowerCase().includes(search.toLowerCase().trim())));
  const text = filtered.filter(r => !r.locked);
  const special = filtered.filter(r => r.locked);
  const selected = data.profiles.find(p => p.id === draft?.selection.profile);
  const connection = selected?.connection && status?.[selected.connection];

  async function submit(selection: ModelSelection | null) {
    if (!draft) return;
    setBusy(true);
    setError(undefined);
    try {
      await save({ ...draft, selection });
      setSaved(draft.task);
      setDraft(undefined);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      setError(code === 'conflict' || code === 'locked' || code === 'headers' ? code : 'saveError');
    } finally { setBusy(false); }
  }

  function row(r: ModelRouteView) {
    const { task, profile, model, source } = r;
    const editing = draft?.task === task;
    const title = task === 'defaults' ? t('settings.models.default') : task;
    return (
      <div key={task} className="min-w-0 space-y-2 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="break-all text-sm font-medium">{title}</span>
              {source !== 'default' && <span className="text-xs text-foreground-tertiary">{t(`settings.models.${source}`)}</span>}
              {saved === task && <span role="status" className="inline-flex items-center gap-1 text-xs text-accent-strong">
                <Check size={12} />{t('settings.models.saved')}
              </span>}
            </div>
            {profile && <p className="break-all font-mono text-xs text-foreground-secondary">{profile} · {model}</p>}
          </div>
          {r.locked ? <LockKeyhole size={14} className="text-foreground-tertiary" aria-hidden />
            : !editing && <Button intent="ghost" size="sm" disabled={!!draft}
              aria-label={t('settings.models.edit', { task: title })}
              onClick={() => {
                setDraft({ task, revision: data.revision, selection: { profile, model } });
                setError(undefined);
                setSaved('');
              }}>
              <Pencil size={14} />
            </Button>}
        </div>
        {editing && (
          <form className="space-y-3 pt-1 text-xs" onSubmit={event => { event.preventDefault(); void submit(draft.selection); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="min-w-0 space-y-1">
                <span>{t('settings.models.provider')}</span>
                <Select className="h-8 w-full" value={draft.selection.profile} required disabled={busy}
                  onChange={event => {
                    const id = event.target.value;
                    const next = data.profiles.find(p => p.id === id);
                    setDraft({ ...draft, selection: { profile: id,
                      model: id === profile ? model : next?.connection ? 'default' : next?.models[0] ?? '' } });
                    setError(undefined);
                  }}>
                  <option value="" disabled>{t('settings.models.choose')}</option>
                  {data.profiles.map(p => <option value={p.id} key={p.id}>
                    {p.id} · {p.connection ? t(`settings.models.${p.connection}`) : p.provider}
                  </option>)}
                </Select>
              </label>
              <label className="min-w-0 space-y-1">
                <span>{t('settings.models.model')}</span>
                <Input required disabled={busy} maxLength={256} className="text-xs" list="model-ids"
                  value={draft.selection.model} onChange={event => {
                    setDraft({ ...draft, selection: { ...draft.selection, model: event.target.value } });
                    setError(undefined);
                  }} />
                <datalist id="model-ids">
                  {selected?.models.map(id => <option key={id} value={id} />)}
                </datalist>
              </label>
            </div>
            {selected?.connection && <p className="text-foreground-secondary">{t('settings.models.cli')}</p>}
            {selected?.missingKey && <p className="text-danger">{t('settings.models.keyMissing')}</p>}
            {connection && ['missing', 'signedOut', 'error'].includes(connection) &&
              <p className="text-danger">{t('settings.models.notReady')}</p>}
            {error && <div role="alert" className="space-x-2 text-danger">
              <span>{t(`settings.models.${error}`)}</span>
              {error === 'conflict' && <Button intent="outline" size="sm" onClick={() => { setDraft(undefined); reload(); }}
                type="button">{t('settings.models.reload')}</Button>}
            </div>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {['custom', 'partial'].includes(source) && <Button type="button" intent="ghost" size="sm"
                disabled={busy} className="mr-auto" onClick={() => submit(null)}>{t('settings.models.useDefault')}</Button>}
              <Button type="button" intent="outline" size="sm" disabled={busy}
                onClick={() => setDraft(undefined)}>{t('common.cancel')}</Button>
              <Button type="submit" size="sm" loading={busy}
                disabled={!selected || !draft.selection.model.trim()}>{t('settings.models.save')}</Button>
            </div>
          </form>
        )}
      </div>
    );
  }

  return (
    <section className="mt-6 space-y-3">
      <SectionLabel>{t('settings.models.routes')}</SectionLabel>
      <p className="text-xs leading-relaxed text-foreground-secondary">{t(data.exists ? 'settings.models.keys' : 'settings.models.init')}</p>
      <Panel>{row(defaults)}</Panel>
      {data.exists && (
        <>
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-3 top-2.5 text-foreground-tertiary" />
            <Input type="search" value={search} onChange={e => setSearch(e.target.value)} disabled={!!draft}
              aria-label={t('settings.models.search')} placeholder={t('settings.models.search')} className="pl-9 text-xs" />
          </div>
          {text.length > 0 && <>
            <SectionLabel>{t('settings.models.text')} · {text.length}</SectionLabel>
            <Panel className="divide-y divide-border">{text.map(row)}</Panel>
          </>}
          {special.length > 0 && <>
            <SectionLabel className="pt-2">{t('settings.models.special')}</SectionLabel>
            <p className="text-xs text-foreground-secondary">{t('settings.models.readonly')}</p>
            <Panel className="divide-y divide-border">{special.map(row)}</Panel>
          </>}
          {!filtered.length && <p className="py-3 text-center text-sm text-foreground-secondary">{t('settings.models.noMatch')}</p>}
        </>
      )}
    </section>
  );
}
