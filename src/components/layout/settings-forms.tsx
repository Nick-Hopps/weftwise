'use client';
import { useState } from 'react';
import { useI18n } from '@/components/i18n-provider';
import { useUIStore } from '@/stores/ui-store';
import { useProfile, useUpdateProfile } from '@/hooks/use-profile';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Panel } from '@/components/ui/panel';
import { Switch } from '@/components/ui/switch';
import { validateIntInRange } from '@/lib/settings-validation';
import { WebSearchProviderSchema, type AppSettings, type AppSettingsPatch, type WorkspaceSettings, type WebSearchProvider } from '@/lib/contracts';
import type { WriteSettings } from './use-reading-preferences';
import { SettingsError, SettingsForm, SettingRow, type ReportDraft } from './settings-rows';

export function ReaderProfilePanel({ report }: { report: ReportDraft }) {
  const { t } = useI18n();
  const { data, isError, isFetching, isFetchedAfterMount, refetch } = useProfile();
  const update = useUpdateProfile();
  const [draft, setDraft] = useState<string>();
  const currentId = useUIStore(s => s.currentSubjectId);
  const [selectedId, selectSubject] = useState<string>();
  const [starts, setStarts] = useState(new Map<string, string>());
  if (isError && !data) return <SettingsError title={t('settings.loadError')} onRetry={() => void refetch()} />;
  if (!data)
    return (
      <p className="text-sm text-foreground-secondary" role="status">
        {t('common.loading')}
      </p>
    );
  const saved = data.profile.backgroundSummary;
  const value = draft ?? saved;
  const subjects = data.teachingStarts;
  // 工作区尚未初始化或当前主题已删除时，不把列表首项当成编辑目标。
  const selected = subjects.find(row => row.subjectId === (selectedId ?? currentId));
  const waitingForCurrent = !selected && currentId && (!isFetchedAfterMount || isFetching || isError);
  const point = selected ? starts.get(selected.subjectId) ?? selected.startingPoint : '';
  const changes = Array.from(starts, ([subjectId, startingPoint]) => ({ subjectId, startingPoint }));
  const available = new Set(subjects.map(row => row.subjectId));
  const missing = changes.some(change => !available.has(change.subjectId));
  const keepOtherDrafts = missing && (value !== saved || changes.some(change => available.has(change.subjectId)));
  return (
    <SettingsForm
      id="personalization"
      dirty={value !== saved || changes.length > 0}
      valid={!missing}
      report={report}
      revertLabel={keepOtherDrafts ? t('settings.profile.start.discardMissing') : undefined}
      reset={() => {
        if (keepOtherDrafts) {
          setStarts(new Map([...starts].filter(([id]) => available.has(id))));
          return;
        }
        setDraft(undefined);
        setStarts(new Map());
      }}
      save={() => update.mutateAsync({
        ...(value !== saved && { backgroundSummary: value }),
        ...(changes.length > 0 && { teachingStarts: changes }),
      })}
    >
      <SettingRow
        layout="stack"
        label={t('settings.section.readerProfile')}
        description={t('settings.profile.description')}
      >
        <Textarea
          rows={4}
          aria-label={t('settings.profile.background.label')}
          placeholder={t('settings.profile.background.placeholder')}
          value={value}
          maxLength={2000}
          onChange={(e) => setDraft(e.target.value === saved ? undefined : e.target.value)}
        />
        <span className="text-right text-xs tabular-nums text-foreground-tertiary">{value.length} / 2000</span>
      </SettingRow>
      {waitingForCurrent ? (
        isError
          ? <SettingsError title={t('settings.loadError')} onRetry={() => void refetch()} />
          : <p className="text-sm text-foreground-secondary" role="status">{t('common.loading')}</p>
      ) : (
        <SettingRow
          layout="stack"
          label={t('settings.profile.start.label')}
          description={t('settings.profile.start.description')}
        >
          <Select
            aria-label={t('settings.profile.start.subject')}
            value={selected?.subjectId ?? ''}
            onChange={e => selectSubject(e.target.value)}
          >
            {!selected && <option value="" disabled>{t('settings.profile.start.subject')}</option>}
            {subjects.map(row => (
              <option key={row.subjectId} value={row.subjectId}>
                {row.name} · {row.slug}{starts.has(row.subjectId) ? ' *' : ''}
              </option>
            ))}
          </Select>
          {selected && (
            <>
              <Textarea
                key={selected.subjectId}
                rows={4}
                maxLength={2000}
                aria-label={t('settings.profile.start.label')}
                placeholder={t('settings.profile.start.placeholder')}
                value={point}
                onChange={e => {
                  selectSubject(selected.subjectId);
                  const next = new Map(starts);
                  if (e.target.value === selected.startingPoint) next.delete(selected.subjectId);
                  else next.set(selected.subjectId, e.target.value);
                  setStarts(next);
                }}
              />
              <span className="text-right text-xs tabular-nums text-foreground-tertiary">{point.length} / 2000</span>
            </>
          )}
        </SettingRow>
      )}
      {missing && <p role="alert" className="text-sm text-danger">{t('settings.profile.start.missing')}</p>}
    </SettingsForm>
  );
}

type Props = { settings: WorkspaceSettings; write: WriteSettings; report: ReportDraft };
function NumberField({
  label,
  description,
  raw,
  onChange,
  min,
  max,
}: {
  label: string;
  description?: string;
  raw: string;
  onChange: (raw: string) => void;
  min: number;
  max: number;
}) {
  const { t } = useI18n();
  const invalid = validateIntInRange(raw, min, max) === null;
  return (
    <SettingRow label={label} description={description}>
      <div className={max >= 1_000_000 ? 'min-w-32 sm:text-right' : 'min-w-0 sm:text-right'}>
        <Input
          type="number"
          aria-label={label}
          aria-invalid={invalid}
          className="h-9 w-28 text-right tabular-nums aria-invalid:border-danger"
          min={min}
          max={max}
          value={raw}
          onChange={(e) => onChange(e.target.value)}
        />
        {invalid && <p className="mt-1 text-xs text-danger">{t('settings.rows.integerRange', { min, max })}</p>}
      </div>
    </SettingRow>
  );
}

const agentNumbers = [
  ['agentMaxSteps', 'settings.agent.maxSteps', 1, 200, 'settings.agent.stepHint'],
  [
    'agentMaxTokensPerJob',
    'settings.agent.tokenBudget',
    10000,
    5000000,
    'settings.agent.tokenBudgetDescription',
  ],
  ['agentMaxParallelSubAgents', 'settings.agent.parallel', 1, 10, 'settings.agent.parallelHint'],
  [
    'ingestConcurrency',
    'settings.agent.ingestConcurrency',
    1,
    4,
    'settings.agent.ingestConcurrencyDescription',
  ],
] as const;
type NumericKey = (typeof agentNumbers)[number][0];
type AutomationDraft = Partial<
  Record<NumericKey, string> & Pick<AppSettings, 'agentTaskRouterMode' | 'agentAutoCurate'>
>;

export function AutomationPanel({ settings, write, report }: Props) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<AutomationDraft>({});
  const patch: Partial<AppSettings> = {};
  let valid = true;
  for (const [key, , min, max] of agentNumbers) {
    if (draft[key] === undefined) continue;
    const n = validateIntInRange(draft[key]!, min, max);
    if (n === null) valid = false;
    else if (n !== settings[key]) patch[key] = n;
  }
  if (draft.agentTaskRouterMode !== undefined && draft.agentTaskRouterMode !== settings.agentTaskRouterMode)
    patch.agentTaskRouterMode = draft.agentTaskRouterMode;
  if (draft.agentAutoCurate !== undefined && draft.agentAutoCurate !== settings.agentAutoCurate)
    patch.agentAutoCurate = draft.agentAutoCurate;
  const field = ([key, name, min, max, hint]: (typeof agentNumbers)[number]) => (
    <NumberField
      key={key}
      label={t(name)}
      description={t(hint)}
      min={min}
      max={max}
      raw={draft[key] ?? String(settings[key])}
      onChange={(value) => setDraft({ ...draft, [key]: value })}
    />
  );
  const mode = draft.agentTaskRouterMode ?? settings.agentTaskRouterMode;
  return (
    <SettingsForm
      id="models"
      dirty={!valid || Object.keys(patch).length > 0}
      valid={valid}
      report={report}
      reset={() => setDraft({})}
      save={() => write(patch)}
    >
      <h4 className="mb-2 text-[13px] font-semibold">{t('settings.agent.flow')}</h4>
      <Panel className="px-3.5 [&>.setting-row:last-child]:border-0">
        <SettingRow
          label={t('settings.agent.autoCurate')}
          description={t('settings.agent.autoCurateDescription')}
        >
          <Switch
            aria-label={t('settings.agent.autoCurate')}
            checked={draft.agentAutoCurate ?? settings.agentAutoCurate}
            onCheckedChange={(v) => setDraft({ ...draft, agentAutoCurate: v })}
          />
        </SettingRow>
        {field(agentNumbers[3])}
      </Panel>
      <h4 className="mb-2 mt-5 text-[13px] font-semibold">{t('settings.agent.limits')}</h4>
      <Panel className="px-3.5 [&>.setting-row:last-child]:border-0">
        {agentNumbers.slice(0, 3).map(field)}
      </Panel>
      <h4 className="mb-2 mt-5 text-[13px] font-semibold">{t('settings.agent.routing')}</h4>
      <Panel className="px-3.5 [&>.setting-row]:border-0">
        <SettingRow label={t('settings.agent.selectionMode')}
          description={t(mode === 'frontmatter-override' ? 'settings.agent.overrideHint' : 'settings.agent.routerHint')}>
          <Select
            aria-label={t('settings.agent.selectionMode')}
            className="max-w-full text-sm"
            value={mode}
            onChange={(e) =>
              setDraft({ ...draft, agentTaskRouterMode: e.target.value as AppSettings['agentTaskRouterMode'] })
            }
          >
            <option value="task-router-only">{t('settings.agent.taskRouterOnly')}</option>
            <option value="frontmatter-override">{t('settings.agent.frontmatterOverride')}</option>
          </Select>
        </SettingRow>
      </Panel>
    </SettingsForm>
  );
}

type SearchTarget = { provider: WebSearchProvider; revision?: string };
type SearchDraft = SearchTarget & (
  | { kind: 'account'; profile: string }
  | { kind: 'key'; value: string; restore: boolean }
  | { kind: 'remove' }
  | { kind: 'confirm' }
);

export function WebPanel({ settings, write, report }: Props) {
  const { t } = useI18n();
  // 密钥编辑只在未撤销时固定目标，主动选择的服务独立保留。
  const [selection, setSelection] = useState<SearchTarget>();
  const [draft, setDraft] = useState<SearchDraft>();
  const [notice, setNotice] = useState<'review' | 'discarded'>();
  const target = draft ?? selection;
  const provider = target?.provider ?? settings.webSearchProvider;
  const revision = settings.webSearchAccountRevisions?.[provider];
  const account = settings.webSearchModelAccounts?.find(row => row.provider === provider);
  const key = draft?.kind === 'key' ? draft.value : '';
  const remove = draft?.kind === 'remove';
  const confirmKey = draft?.kind === 'confirm';
  const profile = draft?.kind === 'account' ? draft.profile : undefined;
  const configured = settings.webSearchConfiguredProviders?.includes(provider)
    ?? (provider === settings.webSearchProvider && settings.webSearchConfigured);
  const service = t(`settings.web.service.${provider}`);
  const [limit, setLimit] = useState<string>();
  const raw = limit ?? String(settings.webSearchMaxResults);
  const max = validateIntInRange(raw, 1, 10);

  // 操作已撤销或另一窗口已完成相同变更时，释放草稿，让后续刷新接管该字段。
  if (target && target.revision !== revision) {
    // 后台刷新也可能切换计费账号。旧勾选、密钥或手选草稿不可转用于新配置。
    setDraft(undefined);
    if (selection) setSelection({ provider, revision });
    setNotice('review');
  }
  if (selection?.provider === settings.webSearchProvider) setSelection(undefined);
  const independent = !account || account.profiles?.length === 0;
  const canRemove = independent ? (account ? account.hasIndependentKey : configured) : account?.canRemoveIndependentKey;
  if (profile && (!account?.profiles?.includes(profile) || account.selected === profile)) setDraft(undefined);
  if (confirmKey && !(independent && account?.missing && account.hasIndependentKey)) setDraft(undefined);
  if (remove && !canRemove) setDraft(undefined);
  if (draft?.kind === 'key' && (!independent || !key.trim() || draft.restore !== !!account?.missing)) setDraft(undefined);
  if (limit !== undefined && max === settings.webSearchMaxResults) setLimit(undefined);

  const patch: AppSettingsPatch = {};
  if (remove) patch.webSearchApiKey = '';
  else if (key.trim()) patch.webSearchApiKey = key.trim();
  if (profile) patch.webSearchModelProfile = profile;
  else if (confirmKey || (account?.missing && key.trim())) patch.webSearchModelProfile = null;
  const switching = provider !== settings.webSearchProvider;
  if (switching || draft) patch.webSearchProvider = provider;
  if (patch.webSearchProvider && target?.revision) patch.webSearchAccountRevision = target.revision;
  const needsAccount = switching && !!account && !configured && !draft;
  if (max !== null && max !== settings.webSearchMaxResults) patch.webSearchMaxResults = max;
  const dirty = max === null || Object.keys(patch).length > 0;
  // 草稿已全部撤销时只提示结果。之后的新编辑无需再次确认这次变更。
  if (notice === 'review' && !dirty) setNotice('discarded');
  if (notice === 'discarded' && dirty) setNotice(undefined);
  const reset = () => {
    setSelection(undefined);
    setDraft(undefined);
    setNotice(undefined);
    setLimit(undefined);
  };
  const clearKey = canRemove && (
    <label className="flex items-center gap-2 text-xs text-foreground-secondary">
      <input
        type="checkbox"
        className="accent-accent"
        checked={remove}
        onChange={e => setDraft(e.target.checked ? { provider, revision, kind: 'remove' } : undefined)}
      />
      {t(account?.missing ? 'settings.web.removeKey' : 'settings.keyClear')}
    </label>
  );
  return (
    <SettingsForm
      id="web"
      accountChanged={!!notice}
      dirty={dirty}
      valid={max !== null && !needsAccount}
      report={report}
      reset={reset}
      save={() => write(patch)}
    >
      <SettingRow label={t('settings.web.provider')} description={t('settings.web.description')}>
        <Select
          aria-label={t('settings.web.provider')}
          value={provider}
          onChange={e => {
            const next = WebSearchProviderSchema.parse(e.target.value);
            setSelection({ provider: next, revision: settings.webSearchAccountRevisions?.[next] });
            setDraft(undefined);
            setNotice(undefined);
          }}
        >
          {WebSearchProviderSchema.options.map(id => (
            <option key={id} value={id}>{t(`settings.web.service.${id}`)}</option>
          ))}
        </Select>
      </SettingRow>
      {account && !account.profiles ? (
        <SettingRow label={t('settings.web.account')} description={account.missing ? undefined : t('settings.models.localOnly')} layout="stack">
          {account.missing && <p role="status" className="text-xs text-danger">{t('settings.web.pausedRemote')}</p>}
          {configured && <span className="text-sm">{t('settings.web.reuseRemote')}</span>}
          {clearKey}
        </SettingRow>
      ) : account?.profiles?.length ? (
        <SettingRow
          label={t('settings.web.account')}
          description={t('settings.web.accountBilling')}
          layout="stack"
        >
          {account.missing && <p role="status" className="text-xs text-danger">{t('settings.web.paused')}</p>}
          {account.profiles.length === 1 && account.selected ? (
            <span className="break-all text-sm">{t('settings.web.reuse', { profile: account.selected })}</span>
          ) : (
            <Select
              aria-label={t('settings.web.account')}
              value={profile ?? account.selected ?? ''}
              onChange={e => setDraft({ provider, revision, kind: 'account', profile: e.target.value })}
            >
              {!account.selected && <option value="" disabled>{t('settings.web.choose')}</option>}
              {account.profiles.map(id => <option key={id} value={id}>{id}</option>)}
            </Select>
          )}
        </SettingRow>
      ) : (
        <SettingRow
          label={t('settings.web.apiKey')}
          description={account?.missing
            ? t(account.hasIndependentKey ? 'settings.web.missingKey' : 'settings.web.enterNewKey')
            : t('settings.web.apiKeyDescription')}
          layout="stack"
        >
          <Input
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            aria-label={t('settings.web.apiKey')}
            value={key}
            maxLength={200}
            disabled={remove || confirmKey}
            placeholder={configured ? t('settings.keyKeep') : t('settings.web.enterKey', { service })}
            onChange={e => setDraft({ provider, revision, kind: 'key', value: e.target.value, restore: !!account?.missing })}
          />
          {account?.missing && account.hasIndependentKey && (
            <label className="flex items-center gap-2 text-xs text-foreground-secondary">
              <input
                type="checkbox"
                className="accent-accent"
                checked={confirmKey}
                onChange={e => setDraft(e.target.checked ? { provider, revision, kind: 'confirm' } : undefined)}
              />
              {t('settings.web.confirmKey')}
            </label>
          )}
          {!account && !configured && !key.trim() && provider !== settings.webSearchProvider && (
            <p role="status" className="text-xs text-foreground-secondary">{t('settings.web.noKey')}</p>
          )}
          {clearKey}
        </SettingRow>
      )}
      <NumberField label={t('settings.web.maxResults')} min={1} max={10} raw={raw} onChange={setLimit} />
    </SettingsForm>
  );
}
