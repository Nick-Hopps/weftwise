'use client';
import { useState } from 'react';
import { useQuery, type UseMutationResult } from '@tanstack/react-query';
import { Keyboard } from 'lucide-react';
import { useUIStore } from '@/stores/ui-store';
import { useI18n } from '@/components/i18n-provider';
import { WeftwiseMark } from '@/components/shared/weftwise-mark';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import type { Locale } from '@/lib/i18n/config';
import { apiFetch } from '@/lib/api-fetch';
import { formatTokenCount } from '@/lib/format';
import type { WorkspaceSettings, SubjectListEntry, UsageWindow, UsageSummaryRow } from '@/lib/contracts';
import { fetchSubjects } from '@/components/subjects/subjects-api';
import { APP_VERSION, type SettingsCategory } from './settings-categories';
import { SettingsModels } from './settings-models';
import { SettingRow, SettingsError, type ReportDraft } from './settings-rows';
import { AppearanceSettings } from './settings-appearance';
import { AutomationPanel, ReaderProfilePanel, WebPanel } from './settings-forms';
import type { ReadingControl, WriteSettings } from './use-reading-preferences';

const WIKI_LANGUAGE_PRESETS = [
  { value: 'English', label: 'English' },
  { value: 'Chinese', label: '中文' },
  { value: 'Japanese', label: '日本語' },
  { value: 'Korean', label: '한국어' },
  { value: 'Spanish', label: 'Español' },
  { value: 'French', label: 'Français' },
  { value: 'German', label: 'Deutsch' },
  { value: 'Portuguese', label: 'Português' },
  { value: 'Italian', label: 'Italiano' },
  { value: 'Russian', label: 'Русский' },
] as const;

export type WikiLanguageSave = Pick<
  UseMutationResult<WorkspaceSettings, Error, string>,
  'mutate' | 'reset' | 'variables' | 'isPending' | 'isError'
>;

export function WikiLanguageFailure({ language }: { language: WikiLanguageSave }) {
  const { t } = useI18n();
  const value = language.variables;
  if (!language.isError || !value) return null;
  const label = WIKI_LANGUAGE_PRESETS.find((option) => option.value === value)?.label ?? value;
  return (
    <div
      role="alert"
      aria-label={t('settings.wikiLanguage.label')}
      className="my-2 flex flex-wrap items-center gap-2 text-sm"
    >
      <span className="mr-auto min-w-0 flex-1 basis-52 text-danger">
        <strong className="block">
          {t('settings.wikiLanguage.label')} · {label}
        </strong>
        {t('settings.saveError')}
      </span>
      <Button size="sm" intent="ghost" onClick={() => language.reset()}>
        {t('settings.revert')}
      </Button>
      <Button size="sm" intent="outline" onClick={() => language.mutate(value)}>
        {t('common.retry')}
      </Button>
    </div>
  );
}

type Props = {
  language: WikiLanguageSave;
  category: SettingsCategory;
  settings?: WorkspaceSettings;
  unavailable: boolean;
  write: WriteSettings;
  reading: ReadingControl;
  report: ReportDraft;
};

export function SettingsContent({ category, settings, unavailable, write, reading, language, report }: Props) {
  const { t } = useI18n();
  const id = category.id;
  const loading = !settings && !unavailable && ['general', 'appearance', 'automation', 'web'].includes(id);
  return (
    <div className="settings-content motion-content">
      <header className="mb-4">
        <h3 className="text-[21px] font-semibold tracking-tight">{category.label}</h3>
        <p className="mt-1 text-[13px] leading-5 text-foreground-secondary">{category.description}</p>
      </header>
      {loading && (
        <div role="status" className="my-3 h-12 animate-pulse rounded-md bg-subtle">
          <span className="sr-only">{t('common.loading')}</span>
        </div>
      )}
      {id === 'general' && <General settings={settings} language={language} />}
      {id === 'appearance' && <AppearanceSettings prefs={settings} control={reading} />}
      {id === 'models' && <SettingsModels report={report} />}
      {id === 'personalization' && <ReaderProfilePanel report={report} />}
      {id === 'automation' && settings && <AutomationPanel settings={settings} report={report} write={write} />}
      {id === 'web' && settings && <WebPanel settings={settings} report={report} write={write} />}
      {id === 'usage' && <UsagePanel />}
      {id === 'about' && (
        <div className="flex flex-col items-center py-12 text-center">
          <WeftwiseMark size={74} />
          <p className="mt-2 font-display text-2xl font-semibold">weftwise 织识</p>
          <span className="my-3 rounded-full bg-accent-subtle px-3 py-1 font-mono text-xs text-accent-strong">
            v{APP_VERSION}
          </span>
          <p className="max-w-sm text-sm leading-7 text-foreground-secondary">{t('settings.aboutIntro')}</p>
        </div>
      )}
    </div>
  );
}

function General({ settings, language }: Pick<Props, 'settings' | 'language'>) {
  const { t, locale, setLocale, isLocalePending } = useI18n();
  const [updated, setUpdated] = useState(false);
  const current = language.isPending || language.isError ? language.variables : settings?.wikiLanguage;
  return (
    <>
      <h4 className="settings-section-title">{t('settings.section.language')}</h4>
      <SettingRow
        label={t('settings.interfaceLanguage.label')}
        description={t('settings.interfaceLanguage.description')}
      >
        <Segmented<Locale>
          aria-label={t('settings.interfaceLanguage.label')}
          value={locale}
          disabled={isLocalePending}
          onChange={(v) => {
            if (locale !== v) setLocale(v);
          }}
          options={[
            { value: 'en', label: t('settings.interfaceLanguage.english') },
            { value: 'zh-CN', label: t('settings.interfaceLanguage.chinese') },
          ]}
        />
      </SettingRow>
      <SettingRow label={t('settings.wikiLanguage.label')} description={t('settings.wikiLanguage.description')}>
        <Select
          aria-label={t('settings.wikiLanguage.label')}
          disabled={!current || language.isPending}
          aria-busy={language.isPending}
          value={current ?? ''}
          onChange={(e) => language.mutate(e.target.value)}
          className="min-w-36 max-w-full"
        >
          {!current && <option value="">{t('common.unavailable')}</option>}
          {current && !WIKI_LANGUAGE_PRESETS.some((o) => o.value === current) && (
            <option value={current}>{t('common.custom', { value: current })}</option>
          )}
          {WIKI_LANGUAGE_PRESETS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </SettingRow>
      {language.isPending && (
        <p role="status" className="mt-1 text-right text-xs text-foreground-secondary">
          {t('settings.autoSaving')}
        </p>
      )}
      <h4 className="settings-section-title">{t('settings.workspace')}</h4>
      <SettingRow label={t('settings.shortcuts')}>
        <Button intent="outline" size="sm" onClick={() => useUIStore.getState().setShortcutsDialogOpen(true)}>
          <Keyboard size={15} aria-hidden />
          {t('settings.showKeys')}
        </Button>
      </SettingRow>
      <SettingRow label={t('nav.layout')} description={t('settings.layoutHint')} className="settings-desktop">
        <Button
          intent="outline"
          size="sm"
          onClick={() => {
            useUIStore.getState().resetDesktopLayout();
            setUpdated(true);
          }}
        >
          {t('nav.resetLayout')}
        </Button>
      </SettingRow>
      {updated && (
        <p role="status" className="mt-3 text-sm text-success">
          {t('settings.resetDone')}
        </p>
      )}
    </>
  );
}

export function usageQueryPath(window: UsageWindow, projectId: 'all' | string): string {
  const base = `/api/usage?window=${window}`;
  return projectId === 'all' ? base : `${base}&subjectId=${encodeURIComponent(projectId)}`;
}

/** Usage 面板：工具栏（时间窗口 + 项目筛选）+ 表格卡片；弹窗打开时取数，无轮询。 */
function UsagePanel() {
  const { t } = useI18n();
  const usageWindowOptions = [
    { value: '7d', label: t('settings.usage.sevenDays') },
    { value: '30d', label: t('settings.usage.thirtyDays') },
    { value: 'all', label: t('settings.usage.allTime') },
  ] satisfies Array<{ value: UsageWindow; label: string }>;
  const [timeWindow, setTimeWindow] = useState<UsageWindow>('30d');
  const [projectId, setProjectId] = useState<'all' | string>('all');
  const subjectsQuery = useQuery<SubjectListEntry[]>({
    queryKey: ['subjects'],
    queryFn: fetchSubjects,
    staleTime: 30_000,
  });
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['usage', timeWindow, projectId],
    queryFn: async () => {
      const res = await apiFetch(usageQueryPath(timeWindow, projectId));
      if (!res.ok) throw new Error('Failed to load usage');
      return (await res.json()) as { window: UsageWindow; rows: UsageSummaryRow[] };
    },
    staleTime: 30_000,
  });

  if (isError || subjectsQuery.isError)
    return (
      <SettingsError
        title={t('settings.usage.error')}
        onRetry={() => {
          if (isError) void refetch();
          if (subjectsQuery.isError) void subjectsQuery.refetch();
        }}
      />
    );
  const rows = data?.rows ?? [];
  const totals = rows.reduce(
    (acc, r) => ({
      calls: acc.calls + r.calls,
      inputTokens: acc.inputTokens + r.inputTokens,
      outputTokens: acc.outputTokens + r.outputTokens,
    }),
    { calls: 0, inputTokens: 0, outputTokens: 0 },
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          value={timeWindow}
          options={usageWindowOptions}
          onChange={setTimeWindow}
          aria-label={t('settings.usage.windowLabel')}
        />
        <Select
          value={projectId}
          aria-label={t('settings.usage.project')}
          disabled={subjectsQuery.isLoading}
          className="min-w-36 max-w-full"
          onChange={(e) => setProjectId(e.target.value)}
        >
          <option value="all">{t('settings.usage.allProjects')}</option>
          {(subjectsQuery.data ?? []).map((subject) => (
            <option key={subject.id} value={subject.id}>
              {subject.name}
            </option>
          ))}
        </Select>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        {isLoading ? (
          <p className="px-4 py-6 text-center text-xs text-foreground-tertiary">{t('common.loading')}</p>
        ) : rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-foreground-tertiary">{t('settings.usage.empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="settings-usage w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-subtle/60 text-left text-xs text-foreground-tertiary">
                  <th className="py-2 pl-4 pr-2 font-medium">
                    {t('settings.usage.task')}
                    <span className="usage-compact"> · {t('settings.usage.model')}</span>
                  </th>
                  <th className="py-2 pr-2 font-medium">{t('settings.usage.model')}</th>
                  <th className="py-2 pr-2 text-right font-medium">{t('settings.usage.calls')}</th>
                  <th className="py-2 pr-2 text-right font-medium">{t('settings.usage.input')}</th>
                  <th className="py-2 pr-4 text-right font-medium">{t('settings.usage.output')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.task}:${r.model}`} className="border-b border-border/50">
                    <td className="py-1.5 pl-4 pr-2 font-mono text-xs">
                      {r.task}
                      <span className="usage-compact font-sans text-foreground-secondary">{r.model}</span>
                    </td>
                    <td
                      className="max-w-[10rem] truncate py-1.5 pr-2 text-xs text-foreground-secondary"
                      title={r.model}
                    >
                      {r.model}
                    </td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{r.calls}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{formatTokenCount(r.inputTokens)}</td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">{formatTokenCount(r.outputTokens)}</td>
                  </tr>
                ))}
                <tr className="bg-subtle/40 font-medium">
                  <td className="py-2 pl-4 pr-2 text-xs">{t('settings.usage.total')}</td>
                  <td className="py-2 pr-2" />
                  <td className="py-2 pr-2 text-right tabular-nums">{totals.calls}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">{formatTokenCount(totals.inputTokens)}</td>
                  <td className="py-2 pr-4 text-right tabular-nums">{formatTokenCount(totals.outputTokens)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="text-xs text-foreground-tertiary">{t('settings.usage.retention')}</p>
    </div>
  );
}
