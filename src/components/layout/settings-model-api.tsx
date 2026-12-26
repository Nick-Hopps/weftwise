'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, KeyRound, Pencil, Plus } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Panel } from '@/components/ui/panel';
import { Select } from '@/components/ui/select';
import {
  MODEL_API_PROVIDERS, ModelApiEditSchema, isModelApiURL, modelApiBaseURL, requiresModelApiKey,
  type ModelApiEdit, type ModelApiProvider, type ModelProfileView, type ModelSettings,
} from '@/lib/contracts';
import { ModelFieldIcon } from './settings-model-icon';

const names = {
  openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', deepseek: 'DeepSeek',
  mistral: 'Mistral', xai: 'xAI', 'openai-compatible': 'OpenAI Compatible', ollama: 'Ollama',
};
export type ApiEditor = {
  snapshot: ModelSettings;
  provider: ModelApiProvider;
  existing?: ModelProfileView;
};
type Props = {
  data: ModelSettings;
  editor?: ApiEditor;
  setEditor: (editor?: ApiEditor) => void;
  save: (edit: ModelApiEdit) => Promise<void>;
  reload: () => Promise<boolean>;
  reloadFailed: boolean;
};

export function ModelApis({ data, editor, setEditor, save, reload, reloadFailed }: Props) {
  const { t } = useI18n();
  const [saved, setSaved] = useState<'apiSaved' | 'apiDefaultSaved'>();
  const managed = data.profiles.filter((p): p is ModelProfileView & { api: NonNullable<ModelProfileView['api']> } => !!p.api);
  const manual = data.profiles.filter(p => !p.connection && !p.oauth && !p.api);
  return (
    <section className="mb-5 space-y-2 border-b border-border pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold">
          <KeyRound aria-hidden size={16} />{t('settings.models.apiConnections')}
        </h4>
        {!editor && (
          <Button size="sm" type="button" onClick={() => setEditor({ snapshot: data, provider: 'openai' })}>
            <Plus aria-hidden size={14} />{t('settings.models.addApi')}
          </Button>
        )}
      </div>
      {editor ? (
        <ApiForm
          data={data}
          editor={editor}
          setEditor={(next) => { setSaved(undefined); setEditor(next); }}
          reload={reload}
          reloadFailed={reloadFailed}
          save={async edit => {
            await save(edit);
            setSaved(edit.makeDefault ? 'apiDefaultSaved' : 'apiSaved');
            setEditor(undefined);
          }}
        />
      ) : (
        <>
          <p className="text-xs leading-5 text-foreground-secondary">{t('settings.models.apiIntro')}</p>
          {saved && (
            <p role="status" className="flex items-center gap-1 text-xs text-accent-strong">
              <Check size={14} aria-hidden />{t(`settings.models.${saved}`)}
            </p>
          )}
          {managed.length > 0 && (
            <Panel className="divide-y divide-border">
              {managed.map(profile => (
                <div key={profile.id} className="flex items-center gap-2 py-2.5 pr-2">
                  <span className="relative w-10 shrink-0"><ModelFieldIcon provider={profile.provider} /></span>
                  <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-medium">{profile.id}</span>
                      {data.routes[0]?.profile === profile.id && (
                        <span className="rounded bg-accent-subtle px-1.5 text-xs text-accent-strong">
                          {t('settings.models.default')} · {data.routes[0].model}
                        </span>
                      )}
                    </div>
                    <p className="text-xs leading-5 text-foreground-secondary">
                      {names[profile.api.provider]} · <span className="inline-block max-w-full">{profile.api.model}</span>
                    </p>
                    {profile.missingKey && <p className="text-xs text-danger">{t('settings.models.keyMissing')}</p>}
                  </div>
                  <Button
                    type="button" intent="ghost" size="sm"
                    aria-label={t('settings.models.editApi', { id: profile.id })}
                    onClick={() => setEditor({ snapshot: data, provider: profile.api.provider, existing: profile })}
                  >
                    <Pencil size={14} aria-hidden />{t('settings.models.change')}
                  </Button>
                </div>
              ))}
            </Panel>
          )}
          {manual.length > 0 && (
            <details className="text-xs leading-5 text-foreground-secondary">
              <summary className="cursor-pointer">{t('settings.models.fileApis', { count: manual.length })}</summary>
              <div className="mt-1 space-y-1 rounded-lg bg-subtle px-3 py-2">
                {manual.map(p => (
                  <p key={p.id} className="break-all">
                    {p.id} · {p.provider} · {t(p.missingKey ? 'settings.models.keyMissing' : 'settings.models.apiConfigured')}
                  </p>
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </section>
  );
}

const errors = ['conflict', 'locked', 'headers', 'duplicate', 'keyRequired', 'baseURL', 'keyFile', 'invalid'] as const;
type ApiError = typeof errors[number] | 'saveError';

function ApiForm({ data, editor, setEditor, save, reload, reloadFailed }: Props & { editor: ApiEditor }) {
  const { t } = useI18n();
  const { snapshot, existing } = editor;
  const previous = existing?.api;
  const [provider, setProvider] = useState(editor.provider);
  const [name, setName] = useState(existing?.id ?? '');
  const [baseURL, setURL] = useState(previous?.baseURL ?? '');
  const [model, setModel] = useState(previous?.model ?? '');
  const [key, setKey] = useState('');
  const [makeDefault, setDefault] = useState(!snapshot.exists);
  const [pending, setPending] = useState<'save' | 'reload'>();
  const busy = !!pending;
  const [error, setError] = useState<ApiError>();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { form.current?.focus(); }, []);
  const stale = data.revision !== snapshot.revision;
  const issue = stale ? 'conflict' : error;
  const compatible = provider === 'openai-compatible';
  const changedURL = previous && (previous.baseURL || undefined) !== modelApiBaseURL(provider, baseURL);
  const keep = previous?.hasKey && !existing?.missingKey && !changedURL;
  const keyRequired = !keep && (requiresModelApiKey(provider) || !!previous?.hasKey);
  const defaultURL = modelApiBaseURL(provider, '') ?? t('settings.models.apiOfficial');
  let suggested: string = provider;
  for (let n = 2; snapshot.profiles.some(p => p.id === suggested); n++) suggested = provider + '-' + n;

  async function retryLoad() {
    if (busy) return;
    setPending('reload');
    try {
      // 缓存已有新版本时直接切换。服务器重载失败则保留表单，密钥仍只在组件内。
      const loaded = (stale && !reloadFailed) || await reload();
      if (loaded && issue === 'conflict') setEditor(undefined);
    } finally {
      setPending(undefined);
    }
  }

  async function submit() {
    if (busy || issue === 'conflict' || reloadFailed) return;
    if (!isModelApiURL(provider, baseURL.trim())) return setError('baseURL');
    if (keyRequired && !key.trim()) return setError('keyRequired');
    const parsed = ModelApiEditSchema.safeParse({
      action: existing ? 'editApi' : 'createApi', revision: snapshot.revision,
      provider, id: name.trim() || suggested, model, baseURL, apiKey: key.trim() || undefined, makeDefault,
    });
    if (!parsed.success) return setError('invalid');
    setPending('save');
    setError(undefined);
    try {
      await save(parsed.data);
    } catch (err) {
      setError(errors.find(code => err instanceof Error && err.message === code) ?? 'saveError');
    } finally {
      setPending(undefined);
    }
  }

  return (
    <form
      className="space-y-3 rounded-lg border border-border bg-canvas p-3 text-xs focus:outline-none"
      tabIndex={-1} ref={form} autoComplete="off"
      onSubmit={event => { event.preventDefault(); void submit(); }}
      onChange={() => { if (error !== 'conflict') setError(undefined); }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="min-w-0 space-y-1">
          <span>{t('settings.models.provider')}</span>
          <span className="relative block">
            <Select
              className="h-10 w-full appearance-none rounded-lg pl-10 pr-7 text-base sm:text-sm"
              disabled={!!existing || busy} value={provider}
              onChange={event => {
                setProvider(event.target.value as ModelApiProvider);
                setKey(''); setURL(''); setModel('');
              }}
            >
              {MODEL_API_PROVIDERS.map(id => <option value={id} key={id}>{names[id]}</option>)}
            </Select>
            <ModelFieldIcon provider={provider} />
            <ChevronDown className="pointer-events-none absolute right-2 top-3" size={15} aria-hidden />
          </span>
        </label>
        <label className="min-w-0 space-y-1">
          <span>{t('settings.models.apiName')}</span>
          <Input value={name} placeholder={suggested} maxLength={80} disabled={!!existing || busy}
            onChange={event => setName(event.target.value)} className="h-10 w-full" />
        </label>
      </div>
      <label className="block space-y-1">
        <span>{t('settings.models.urlLabel')}</span>
        <Input type="url" className="h-10 w-full" spellCheck={false} required={compatible} disabled={busy}
          placeholder={compatible ? t('settings.models.urlExample') : defaultURL} maxLength={2048}
          value={baseURL} onChange={event => setURL(event.target.value)} />
      </label>
      <label className="block space-y-1">
        <span>{t('settings.models.keyLabel')}</span>
        <Input type="password" className="h-10 w-full" autoComplete="new-password" disabled={busy}
          required={keyRequired} maxLength={8192} value={key} onChange={event => setKey(event.target.value)}
          placeholder={keep ? t('settings.keyKeep') : keyRequired ? t('settings.models.keyPrompt') : t('settings.models.apiOptional')} />
      </label>
      {changedURL && previous.hasKey && <p className="text-warning">{t('settings.models.keyRequired')}</p>}
      <label className="block space-y-1">
        <span>{t('settings.models.apiModel')}</span>
        <span className="relative block">
          <Input className="h-10 w-full pl-10" required disabled={busy} maxLength={256} value={model}
            spellCheck={false} placeholder={t('settings.models.apiModelHint')} onChange={event => setModel(event.target.value)} />
          <ModelFieldIcon provider={provider} model={model} />
        </span>
      </label>
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input type="checkbox" className="size-4 accent-accent" checked={makeDefault}
          disabled={!snapshot.exists || busy} onChange={event => setDefault(event.target.checked)} />
        {t('settings.models.makeDefault')}
      </label>
      <div className="space-y-1 leading-5 text-foreground-secondary">
        <p>{t(!snapshot.exists ? 'settings.models.firstApi' : makeDefault ? 'settings.models.switchApi' : 'settings.models.assignApi')}</p>
        {existing && <p>{t('settings.models.sharedApi')}</p>}
        <p>{t('settings.models.apiSecurity')}</p>
      </div>
      {(issue || reloadFailed) && (
        <div role="alert" className="space-x-2 leading-5 text-danger">
          {issue && <span>{t(`settings.models.${issue}`)}</span>}
          {reloadFailed && <span>{t('settings.models.config')}</span>}
          {(issue === 'conflict' || reloadFailed) && (
            <Button type="button" intent="outline" size="sm" disabled={busy}
              loading={pending === 'reload'} onClick={retryLoad}>
              {t('settings.models.reload')}
            </Button>
          )}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" intent="outline" size="sm" disabled={busy} onClick={() => setEditor(undefined)}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" size="sm" loading={pending === 'save'} disabled={busy || issue === 'conflict' || reloadFailed}>
          {t('settings.models.save')}
        </Button>
      </div>
    </form>
  );
}
