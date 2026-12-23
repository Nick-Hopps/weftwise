'use client';
import { useState } from 'react';
import type { UseMutationResult } from '@tanstack/react-query';
import { Keyboard, Layers3 } from 'lucide-react';
import { useUIStore } from '@/stores/ui-store';
import { useI18n } from '@/components/i18n-provider';
import { WeftwiseMark } from '@/components/shared/weftwise-mark';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import type { Locale } from '@/lib/i18n/config';
import type { ModelDiscovery, WorkspaceSettings } from '@/lib/contracts';
import { UsagePanel } from './settings-usage';
import { APP_VERSION, modelTabForSearch, type SettingsCategory } from './settings-categories';
import { SettingsModels } from './settings-models';
import { SettingRow, type ReportDraft } from './settings-rows';
import { AppearanceSettings } from './settings-appearance';
import { ReaderProfilePanel, WebPanel } from './settings-forms';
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
  search: string;
  discovery?: ModelDiscovery | null;
  settings?: WorkspaceSettings;
  unavailable: boolean;
  write: WriteSettings;
  reading: ReadingControl;
  report: ReportDraft;
};

export function SettingsContent({ category, search, discovery, settings, unavailable, write, reading, language, report }: Props) {
  const { t } = useI18n();
  const id = category.id;
  const loading = !settings && !unavailable && ['general', 'appearance', 'web'].includes(id);
  return (
    <div className="settings-content motion-content">
      <header className={id === 'models' ? 'mb-2 flex flex-wrap items-center justify-between gap-2' : 'mb-4'}>
        <h3 className="text-[21px] font-semibold tracking-tight">{category.label}</h3>
        {id === 'models' ? (
          <span className="flex items-center gap-1.5 text-xs text-foreground-secondary">
            <Layers3 size={14} aria-hidden />{t('settings.models.scope')}
          </span>
        ) : <p className="mt-1 text-[13px] leading-5 text-foreground-secondary">{category.description}</p>}
      </header>
      {loading && (
        <div role="status" className="my-3 h-12 animate-pulse rounded-md bg-subtle">
          <span className="sr-only">{t('common.loading')}</span>
        </div>
      )}
      {id === 'general' && <General settings={settings} language={language} />}
      {id === 'appearance' && <AppearanceSettings prefs={settings} control={reading} />}
      {id === 'models' && (
        <SettingsModels report={report} settings={settings} unavailable={unavailable} write={write}
          discovery={discovery} searchTab={modelTabForSearch(search)} />
      )}
      {id === 'personalization' && <ReaderProfilePanel report={report} />}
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
