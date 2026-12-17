'use client';
import { useState } from 'react';
import { useI18n } from '@/components/i18n-provider';
import { useProfile, useUpdateProfile } from '@/hooks/use-profile';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { validateIntInRange } from '@/lib/settings-validation';
import type { AppSettings, WorkspaceSettings } from '@/lib/contracts';
import type { WriteSettings } from './use-reading-preferences';
import { SettingsError, SettingsForm, SettingRow, type ReportDraft } from './settings-rows';

export function ReaderProfilePanel({ report }: { report: ReportDraft }) {
  const { t } = useI18n();
  const { data, isError, refetch } = useProfile();
  const update = useUpdateProfile();
  const [draft, setDraft] = useState<string>();
  if (isError && !data) return <SettingsError title={t('settings.loadError')} onRetry={() => void refetch()} />;
  if (!data)
    return (
      <p className="text-sm text-foreground-secondary" role="status">
        {t('common.loading')}
      </p>
    );
  const saved = data.profile.backgroundSummary;
  const value = draft ?? saved;
  return (
    <SettingsForm
      id="personalization"
      dirty={value !== saved}
      report={report}
      reset={() => setDraft(undefined)}
      save={() => update.mutateAsync({ backgroundSummary: value })}
    >
      <SettingRow
        layout="stack"
        label={t('settings.section.readerProfile')}
        description={t('settings.profile.description')}
      >
        <Textarea
          rows={7}
          aria-label={t('settings.profile.background.label')}
          placeholder={t('settings.profile.background.placeholder')}
          value={value}
          maxLength={2000}
          onChange={(e) => setDraft(e.target.value)}
        />
        <span className="text-right text-xs tabular-nums text-foreground-tertiary">{value.length} / 2000</span>
      </SettingRow>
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
      <div className="min-w-0 sm:text-right">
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
  ['agentMaxSteps', 'settings.agent.maxSteps', 1, 200],
  [
    'agentMaxTokensPerJob',
    'settings.agent.tokenBudget',
    10000,
    5000000,
    'settings.agent.tokenBudgetDescription',
  ],
  ['agentMaxParallelSubAgents', 'settings.agent.parallel', 1, 10],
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
  return (
    <SettingsForm
      id="automation"
      dirty={!valid || Object.keys(patch).length > 0}
      valid={valid}
      report={report}
      reset={() => setDraft({})}
      save={() => write(patch)}
    >
      {agentNumbers.map(([key, name, min, max, hint]) => (
        <NumberField
          key={key}
          label={t(name)}
          description={hint && t(hint)}
          min={min}
          max={max}
          raw={draft[key] ?? String(settings[key])}
          onChange={(value) => setDraft({ ...draft, [key]: value })}
        />
      ))}
      <SettingRow label={t('settings.agent.selectionMode')}>
        <Select
          aria-label={t('settings.agent.selectionMode')}
          className="max-w-full text-sm"
          value={draft.agentTaskRouterMode ?? settings.agentTaskRouterMode}
          onChange={(e) =>
            setDraft({ ...draft, agentTaskRouterMode: e.target.value as AppSettings['agentTaskRouterMode'] })
          }
        >
          <option value="task-router-only">{t('settings.agent.taskRouterOnly')}</option>
          <option value="frontmatter-override">{t('settings.agent.frontmatterOverride')}</option>
        </Select>
      </SettingRow>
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
    </SettingsForm>
  );
}

export function WebPanel({ settings, write, report }: Props) {
  const { t } = useI18n();
  const [key, setKey] = useState('');
  const [remove, setRemove] = useState(false);
  const [limit, setLimit] = useState<string>();
  const raw = limit ?? String(settings.webSearchMaxResults);
  const max = validateIntInRange(raw, 1, 10);
  const patch: Partial<AppSettings> = {};
  if (remove) patch.webSearchApiKey = '';
  else if (key.trim()) patch.webSearchApiKey = key.trim();
  if (max !== null && max !== settings.webSearchMaxResults) patch.webSearchMaxResults = max;
  const reset = () => {
    setKey('');
    setLimit(undefined);
    setRemove(false);
  };
  return (
    <SettingsForm
      id="web"
      dirty={max === null || Object.keys(patch).length > 0}
      valid={max !== null}
      report={report}
      reset={reset}
      save={() => write(patch)}
    >
      <SettingRow label={t('settings.web.provider')} description={t('settings.web.description')}>
        <span className="text-sm text-foreground-secondary">{t('settings.web.service')}</span>
      </SettingRow>
      <SettingRow
        label={t('settings.web.apiKey')}
        description={t('settings.web.apiKeyDescription')}
        layout="stack"
      >
        <Input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          aria-label={t('settings.web.apiKey')}
          value={key}
          maxLength={200}
          disabled={remove}
          placeholder={settings.webSearchConfigured ? t('settings.keyKeep') : 'tvly-…'}
          onChange={(e) => setKey(e.target.value)}
        />
        {!!settings.webSearchConfigured && (
          <label className="flex items-center gap-2 text-xs text-foreground-secondary">
            <input
              type="checkbox"
              className="accent-accent"
              checked={remove}
              onChange={(e) => {
                setRemove(e.target.checked);
                setKey('');
              }}
            />
            {t('settings.keyClear')}
          </label>
        )}
      </SettingRow>
      <NumberField label={t('settings.web.maxResults')} min={1} max={10} raw={raw} onChange={setLimit} />
    </SettingsForm>
  );
}
