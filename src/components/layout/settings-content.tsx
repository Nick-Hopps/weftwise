'use client';

/**
 * Settings 的右侧内容区：五个一级入口按用户任务组织，原有设置模块作为
 * section 组合渲染。section = 小标签 + 可选组描述 + 边框卡片，卡片内行
 * 由 divide-y 分隔（行原语自持 padding，见 settings-rows.tsx）。
 * query / mutation 由 SettingsDialog 持有并通过 props 注入，
 * 本文件只负责渲染与本地交互。服务端 app_settings 表是唯一真实源，不写 Zustand。
 */

import { useUIStore } from '@/stores/ui-store';
import { Button } from '@/components/ui/button';
import { SettingsModels } from './settings-models';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { SectionLabel } from '@/components/ui/panel';
import { apiFetch } from '@/lib/api-fetch';
import { cn } from '@/lib/cn';
import { formatTokenCount } from '@/lib/format';
import {
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_READING_FONT,
  type ReadingFont,
  type AppSettings,
  type SubjectListEntry,
  type UsageWindow,
  type UsageSummaryRow,
} from '@/lib/contracts';
import { fetchSubjects } from '@/components/subjects/subjects-api';
import { useProfile, useUpdateProfile } from '@/hooks/use-profile';
import { useI18n } from '@/components/i18n-provider';
import type { Locale } from '@/lib/i18n/config';
import {
  SettingRow,
  SwitchRow,
  SegmentedRow,
  SelectRow,
  NumberRow,
  TextRow,
  TextareaRow,
  type RowSaveState,
} from './settings-rows';
import {
  APP_VERSION,
  SETTINGS_SECTIONS,
  getSettingsCategories,
  type CategoryId,
  type SettingsSectionId,
} from './settings-categories';

/** mutation → RowSaveState 适配。*/
function toSave(m: { isPending: boolean; isError: boolean; error: unknown }): RowSaveState {
  return { pending: m.isPending, error: m.isError ? m.error : undefined };
}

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

interface SaveLanguageMutation {
  mutate: (v: string) => void;
  isPending: boolean;
  isError: boolean;
  error: unknown;
}

interface SavePartialMutation {
  mutate: (patch: Partial<AppSettings>) => void;
  isPending: boolean;
  isError: boolean;
  error: unknown;
}

interface SettingsContentProps {
  active: CategoryId;
  settings: AppSettings | undefined;
  settingsLoading: boolean;
  saveLanguage: SaveLanguageMutation;
  savePartial: SavePartialMutation;
}

export function SettingsContent(props: SettingsContentProps) {
  const { t } = useI18n();
  const category = getSettingsCategories(t).find((c) => c.id === props.active);
  const sections: readonly SettingsSectionId[] = SETTINGS_SECTIONS[props.active];

  return (
    <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain bg-surface">
      <div key={props.active} className="p-4 motion-content sm:p-6 md:p-7">
        <header className="mb-6">
          <h3 className="text-xl font-semibold tracking-tight text-foreground">{category?.label}</h3>
          <p className="mt-1.5 text-sm leading-relaxed text-foreground-secondary">{category?.description}</p>
        </header>

        <div className="space-y-6">
          {sections.includes('language') && (
            <SettingsSection title={t('settings.section.language')}>
              <InterfaceLanguageRow />
              <WikiLanguageRow
                settings={props.settings}
                settingsLoading={props.settingsLoading}
                saveLanguage={props.saveLanguage}
              />
            </SettingsSection>
          )}

          {sections.includes('reading') && (
            <SettingsSection title={t('settings.section.reading')}>
              <SegmentedRow<ReadingFont>
                label={t('settings.readingFont')}
                value={props.settings?.readingFont ?? DEFAULT_READING_FONT}
                options={[
                  { value: 'serif', label: t('settings.serif') },
                  { value: 'sans', label: t('settings.sans') },
                ]}
                onSave={(readingFont) => props.savePartial.mutate({ readingFont })}
                save={toSave(props.savePartial)}
              />
              <NumberRow
                label={t('settings.bodyFontSize.label')}
                description={t('settings.bodyFontSize.description')}
                value={props.settings?.bodyFontSize ?? DEFAULT_BODY_FONT_SIZE}
                min={14}
                max={22}
                onSave={(value) => props.savePartial.mutate({ bodyFontSize: value })}
                save={toSave(props.savePartial)}
              />
              <SettingRow label={t('nav.layout')} className="hidden lg:block">
                <Button intent="outline" size="sm" onClick={() => useUIStore.getState().resetDesktopLayout()}>
                  {t('nav.resetLayout')}
                </Button>
              </SettingRow>
            </SettingsSection>
          )}

          {sections.includes('reader-profile') && (
            <SettingsSection
              title={t('settings.section.readerProfile')}
              description={t('settings.profile.description')}
            >
              <ReaderProfilePanel />
            </SettingsSection>
          )}

          {sections.includes('agents') && (
            <SettingsSection title={t('settings.section.agentBehavior')}>
              <AgentsPanel settings={props.settings} savePartial={props.savePartial} />
            </SettingsSection>
          )}

          {sections.includes('web-search') && (
            <SettingsSection
              title={t('settings.section.webGrounding')}
              description={t('settings.web.description')}
            >
              <WebSearchPanel settings={props.settings} savePartial={props.savePartial} />
            </SettingsSection>
          )}

          {sections.includes('models') && <SettingsModels />}

          {sections.includes('usage') && (
            <SettingsSection title={t('settings.section.usage')} variant="plain">
              <UsagePanel />
            </SettingsSection>
          )}

          {props.active === 'general' && (
            <div className="flex items-baseline justify-between border-t border-border pt-5 text-xs md:hidden">
              <span className="font-medium text-foreground-secondary">weftwise 织识</span>
              <span className="tabular-nums text-foreground-tertiary">v{APP_VERSION}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SettingsSection({
  title,
  description,
  variant = 'card',
  children,
}: {
  title: string;
  description?: string;
  /** card：行进边框卡片、divide-y 分组；plain：内容自带容器（如 Usage 表格）。*/
  variant?: 'card' | 'plain';
  children: React.ReactNode;
}) {
  return (
    <section>
      <SectionLabel>{title}</SectionLabel>
      {description && (
        <p className="mt-1.5 max-w-prose text-xs leading-relaxed text-foreground-tertiary">
          {description}
        </p>
      )}
      <div
        className={cn(
          'mt-2.5',
          variant === 'card' &&
            'divide-y divide-border-subtle overflow-hidden rounded-xl border border-border bg-surface shadow-xs',
        )}
      >
        {children}
      </div>
    </section>
  );
}

function InterfaceLanguageRow() {
  const { locale, setLocale, isLocalePending, t } = useI18n();
  return (
    <SegmentedRow<Locale>
      label={t('settings.interfaceLanguage.label')}
      description={t('settings.interfaceLanguage.description')}
      value={locale}
      options={[
        { value: 'en', label: t('settings.interfaceLanguage.english') },
        { value: 'zh-CN', label: t('settings.interfaceLanguage.chinese') },
      ]}
      onSave={setLocale}
      save={{ pending: isLocalePending, error: undefined }}
    />
  );
}

// 读者画像：走 /api/profile（独立 user_profiles 表，非 app_settings），不写 Zustand。
// stylePrefs 旋钮随 reshape 退役（P3）移除；backgroundSummary 仍是 reenrich 补写探针的输入。
function ReaderProfilePanel() {
  const { t } = useI18n();
  const { data, isLoading } = useProfile();
  const update = useUpdateProfile();

  if (isLoading || !data) {
    return <p className="px-4 py-3 text-xs text-foreground-tertiary">{t('common.loading')}</p>;
  }
  const profile = data.profile;

  return (
    <TextareaRow
      label={t('settings.profile.background.label')}
      description={t('settings.profile.background.description')}
      value={profile.backgroundSummary}
      placeholder={t('settings.profile.background.placeholder')}
      onSave={(v) => update.mutate({ backgroundSummary: v })}
      save={toSave(update)}
    />
  );
}

function WikiLanguageRow({
  settings,
  settingsLoading,
  saveLanguage,
}: Pick<SettingsContentProps, 'settings' | 'settingsLoading' | 'saveLanguage'>) {
  const { t } = useI18n();
  const savedLanguage = settings?.wikiLanguage ?? '';
  const presetValues = new Set<string>(WIKI_LANGUAGE_PRESETS.map((p) => p.value));
  const languageOptions: { value: string; label: string }[] = WIKI_LANGUAGE_PRESETS.map((p) => ({
    value: p.value,
    label: p.label,
  }));
  if (savedLanguage && !presetValues.has(savedLanguage)) {
    languageOptions.unshift({ value: savedLanguage, label: t('common.custom', { value: savedLanguage }) });
  }
  return (
    <SelectRow
      label={t('settings.wikiLanguage.label')}
      description={t('settings.wikiLanguage.description')}
      value={savedLanguage}
      options={languageOptions}
      disabled={settingsLoading}
      onSave={(v) => saveLanguage.mutate(v)}
      save={toSave(saveLanguage)}
    />
  );
}

function AgentsPanel({
  settings,
  savePartial,
}: Pick<SettingsContentProps, 'settings' | 'savePartial'>) {
  const { t } = useI18n();
  const save = toSave(savePartial);
  return (
    <>
      <NumberRow
        label={t('settings.agent.maxSteps')}
        value={settings?.agentMaxSteps ?? 25}
        min={1}
        max={200}
        onSave={(v) => savePartial.mutate({ agentMaxSteps: v })}
        save={save}
      />
      <NumberRow
        label={t('settings.agent.tokenBudget')}
        description={t('settings.agent.tokenBudgetDescription')}
        value={settings?.agentMaxTokensPerJob ?? 500_000}
        min={10_000}
        max={5_000_000}
        onSave={(v) => savePartial.mutate({ agentMaxTokensPerJob: v })}
        save={save}
      />
      <NumberRow
        label={t('settings.agent.parallel')}
        value={settings?.agentMaxParallelSubAgents ?? 3}
        min={1}
        max={10}
        onSave={(v) => savePartial.mutate({ agentMaxParallelSubAgents: v })}
        save={save}
      />
      <SegmentedRow
        label={t('settings.agent.selectionMode')}
        value={settings?.agentTaskRouterMode ?? 'frontmatter-override'}
        options={[
          { value: 'task-router-only', label: t('settings.agent.taskRouterOnly') },
          { value: 'frontmatter-override', label: t('settings.agent.frontmatterOverride') },
        ]}
        onSave={(v) =>
          savePartial.mutate({
            agentTaskRouterMode: v as 'task-router-only' | 'frontmatter-override',
          })
        }
        save={save}
      />
      <SwitchRow
        label={t('settings.agent.autoCurate')}
        description={t('settings.agent.autoCurateDescription')}
        checked={settings?.agentAutoCurate ?? true}
        onSave={(v) => savePartial.mutate({ agentAutoCurate: v })}
        save={save}
      />
      <NumberRow
        label={t('settings.agent.ingestConcurrency')}
        description={t('settings.agent.ingestConcurrencyDescription')}
        value={settings?.ingestConcurrency ?? 2}
        min={1}
        max={4}
        onSave={(v) => savePartial.mutate({ ingestConcurrency: v })}
        save={save}
      />
    </>
  );
}

function WebSearchPanel({
  settings,
  savePartial,
}: Pick<SettingsContentProps, 'settings' | 'savePartial'>) {
  const { t } = useI18n();
  const save = toSave(savePartial);
  return (
    <>
      <TextRow
        label={t('settings.web.apiKey')}
        description={t('settings.web.apiKeyDescription')}
        type="password"
        placeholder="tvly-…"
        value={settings?.webSearchApiKey ?? ''}
        onSave={(v) => savePartial.mutate({ webSearchApiKey: v })}
        save={save}
      />
      <NumberRow
        label={t('settings.web.maxResults')}
        value={settings?.webSearchMaxResults ?? 5}
        min={1}
        max={10}
        onSave={(v) => savePartial.mutate({ webSearchMaxResults: v })}
        save={save}
      />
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
  const { data, isLoading } = useQuery({
    queryKey: ['usage', timeWindow, projectId],
    queryFn: async () => {
      const res = await apiFetch(usageQueryPath(timeWindow, projectId));
      if (!res.ok) throw new Error('Failed to load usage');
      return (await res.json()) as { window: UsageWindow; rows: UsageSummaryRow[] };
    },
    staleTime: 30_000,
  });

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
          className="min-w-36"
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
            <table className="w-full min-w-[34rem] text-sm">
              <thead>
                <tr className="border-b border-border bg-subtle/60 text-left text-xs text-foreground-tertiary">
                  <th className="py-2 pl-4 pr-2 font-medium">{t('settings.usage.task')}</th>
                  <th className="py-2 pr-2 font-medium">{t('settings.usage.model')}</th>
                  <th className="py-2 pr-2 text-right font-medium">{t('settings.usage.calls')}</th>
                  <th className="py-2 pr-2 text-right font-medium">{t('settings.usage.input')}</th>
                  <th className="py-2 pr-4 text-right font-medium">{t('settings.usage.output')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.task}:${r.model}`} className="border-b border-border/50">
                    <td className="py-1.5 pl-4 pr-2 font-mono text-xs">{r.task}</td>
                    <td
                      className="max-w-[10rem] truncate py-1.5 pr-2 text-xs text-foreground-secondary"
                      title={r.model}
                    >
                      {r.model}
                    </td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{r.calls}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">
                      {formatTokenCount(r.inputTokens)}
                    </td>
                    <td className="py-1.5 pr-4 text-right tabular-nums">
                      {formatTokenCount(r.outputTokens)}
                    </td>
                  </tr>
                ))}
                <tr className="bg-subtle/40 font-medium">
                  <td className="py-2 pl-4 pr-2 text-xs">{t('settings.usage.total')}</td>
                  <td className="py-2 pr-2" />
                  <td className="py-2 pr-2 text-right tabular-nums">{totals.calls}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">
                    {formatTokenCount(totals.inputTokens)}
                  </td>
                  <td className="py-2 pr-4 text-right tabular-nums">
                    {formatTokenCount(totals.outputTokens)}
                  </td>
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
