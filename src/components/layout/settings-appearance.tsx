'use client';

import type { CSSProperties } from 'react';
import 'lxgw-wenkai-webfont/lxgwwenkai-regular.css';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Segmented } from '@/components/ui/segmented';
import { readingCssValues } from '@/lib/body-font-size';
import type { ReadingPreferences } from '@/lib/contracts';
import { useUIStore } from '@/stores/ui-store';
import type { ReadingControl } from './use-reading-preferences';
import { SettingRow } from './settings-rows';

const themes = [
  ['light', Sun],
  ['dark', Moon],
  ['system', Monitor],
] as const;
const fields = [
  ['bodyFontSize', 'settings.bodyFontSize.label', 14, 22, 1],
  ['readingLineHeight', 'settings.lineHeight', 1.5, 2.2, 0.1],
  ['readingWidth', 'settings.readingWidth', 600, 840, 20],
] as const;

function ColorSamples() {
  const { t } = useI18n();
  const mode = useUIStore((s) => s.themeMode);
  const setMode = useUIStore((s) => s.setThemeMode);
  return (
    <fieldset className="theme-choices">
      <legend className="sr-only">{t('settings.theme')}</legend>
      {themes.map(([id, Icon]) => (
        <label key={id} data-appearance={id}>
          <input
            className="sr-only"
            type="radio"
            name="device-theme"
            value={id}
            checked={mode === id}
            onChange={() => setMode(id)}
          />
          <span className="theme-sample" aria-hidden>
            <span>
              <i />
              <i />
              <i />
            </span>
            <span>
              <i />
              <i />
              <i />
              <i />
            </span>
            {mode === id && (
              <b>
                <Check size={12} strokeWidth={3} />
              </b>
            )}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Icon size={13} aria-hidden />
            {t(`settings.theme.${id}`)}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function ReadingSaveFailure({ control }: { control: ReadingControl }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="my-2 flex flex-wrap items-center gap-2 text-sm">
      <span className="mr-auto text-danger">{t('settings.autofailed')}</span>
      <Button intent="ghost" size="sm" onClick={control.discard}>
        {t('settings.revert')}
      </Button>
      <Button intent="outline" size="sm" onClick={() => void control.retry()}>
        {t('common.retry')}
      </Button>
    </div>
  );
}

export function AppearanceSettings({
  prefs,
  control,
}: {
  prefs?: ReadingPreferences;
  control: ReadingControl;
}) {
  const { t } = useI18n();
  const reduce = useUIStore((s) => s.reduceMotion);
  const setReduce = useUIStore((s) => s.setReduceMotion);
  const value = prefs && { ...prefs, ...control.changes };
  return (
    <>
      <ColorSamples />
      {value && (
        <>
          <div className="reading-options">
            <SettingRow label={t('settings.readingFont')}>
              <Segmented
                value={value.readingFont}
                aria-label={t('settings.readingFont')}
                options={[
                  { value: 'serif', label: t('settings.serif') },
                  { value: 'sans', label: t('settings.sans') },
                  { value: 'wenkai', label: t('settings.wenkai') },
                ]}
                onChange={(font) => control.change({ readingFont: font })}
              />
            </SettingRow>
            {fields.map(([key, name, min, max, step]) => {
              const display = key === 'readingLineHeight' ? value[key].toFixed(1) : value[key] + 'px';
              return (
                <SettingRow label={t(name)} key={key}>
                  <div className="setting-range">
                    <input
                      type="range"
                      aria-label={t(name)}
                      aria-valuetext={display}
                      min={min}
                      max={max}
                      step={step}
                      value={value[key]}
                      onChange={(event) => control.change({ [key]: event.target.valueAsNumber })}
                    />
                    <span aria-hidden className="text-right text-xs tabular-nums text-foreground-secondary">
                      {display}
                    </span>
                  </div>
                </SettingRow>
              );
            })}
          </div>
          <section
            aria-label={t('settings.readingPreview')}
            data-reading-font={value.readingFont}
            className="reading-sample"
            style={readingCssValues(value) as CSSProperties}
          >
            <div className="flex items-center justify-between gap-2 text-xs text-foreground-secondary">
              <span>{t('settings.readingPreview')}</span>
              <span role="status">
                {control.status === 'pending'
                  ? t('settings.autoSaving')
                  : control.status === 'saved'
                    ? t('settings.autoSaved')
                    : control.status !== 'error'
                      ? t('settings.automatic')
                      : null}
              </span>
            </div>
            <p className="font-prose text-prose-body">{t('settings.sample')}</p>
          </section>
          {control.status === 'error' && <ReadingSaveFailure control={control} />}
        </>
      )}
      <SettingRow label={t('settings.reduce')} description={t('settings.reduceHint')}>
        <Switch aria-label={t('settings.reduce')} checked={reduce} onCheckedChange={setReduce} />
      </SettingRow>
    </>
  );
}
