'use client';

import { BookOpen, BrainCircuit, Check, Feather, Globe, Leaf, Music, Orbit, Shapes } from 'lucide-react';
import { DEFAULT_SUBJECT_APPEARANCE, type SubjectAppearance, SubjectAppearanceSchema } from '@/lib/contracts';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';

const icons = {
  brain: BrainCircuit,
  orbit: Orbit,
  shapes: Shapes,
  book: BookOpen,
  feather: Feather,
  music: Music,
  globe: Globe,
  leaf: Leaf,
};

export function SubjectBadge({
  subject,
  size = 'sm',
}: {
  subject?: Partial<SubjectAppearance>;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}) {
  const { icon = DEFAULT_SUBJECT_APPEARANCE.icon, color = DEFAULT_SUBJECT_APPEARANCE.color } = subject ?? {};
  const Icon = icons[icon] ?? BookOpen;
  return (
    <span
      aria-hidden
      data-subject-icon={icon}
      data-subject-color={color}
      className={cn(
        'subject-badge grid shrink-0 place-items-center',
        size === 'lg'
          ? 'h-12 w-12 rounded-xl'
          : size === 'md'
            ? 'h-9 w-9 rounded-lg'
            : size === 'sm'
              ? 'h-6 w-6 rounded-md'
              : 'h-4 w-4 rounded-sm',
      )}
    >
      <Icon size={{ xs: 13, sm: 15, md: 19, lg: 24 }[size]} strokeWidth={1.8} />
    </span>
  );
}

/** 主题图标的独立字形，供卡片封面水印等装饰场景使用。 */
export function SubjectGlyph({
  icon,
  size = 18,
  strokeWidth = 1.8,
  className,
}: {
  icon?: SubjectAppearance['icon'];
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  const Icon = icons[icon ?? DEFAULT_SUBJECT_APPEARANCE.icon] ?? BookOpen;
  return <Icon size={size} strokeWidth={strokeWidth} className={className} aria-hidden />;
}

export function AppearancePicker({
  value,
  onChange,
  disabled,
}: {
  value: SubjectAppearance;
  onChange: (value: SubjectAppearance) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3" data-subject-color={value.color}>
      <legend className="sr-only">{t('subjects.dialog.sectionAppearance')}</legend>
      <div className="grid gap-1.5 min-[480px]:grid-cols-[52px_1fr] min-[480px]:items-center">
        <div className="text-xs font-medium text-foreground-secondary">{t('subjects.icons')}</div>
        <div className="grid grid-cols-4 gap-1.5 min-[400px]:grid-cols-8" role="group" aria-label={t('subjects.icons')}>
          {SubjectAppearanceSchema.shape.icon.options.map((icon) => {
            const Icon = icons[icon];
            const label = t(`subjects.icon.${icon}`);
            const active = value.icon === icon;
            return (
              <button
                key={icon}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={active}
                onClick={() => onChange({ ...value, icon })}
                className={cn(
                  'focus-ring grid h-9 place-items-center rounded-[9px] border transition-colors',
                  active
                    ? 'subject-icon-selected'
                    : 'border-border bg-surface text-foreground-secondary hover:border-border-strong hover:bg-subtle',
                )}
              >
                <Icon size={17} strokeWidth={1.8} aria-hidden />
              </button>
            );
          })}
        </div>
      </div>
      <div className="grid gap-1.5 min-[480px]:grid-cols-[52px_1fr] min-[480px]:items-center">
        <div className="text-xs font-medium text-foreground-secondary">{t('subjects.colors')}</div>
        <div className="flex flex-wrap gap-1 min-[400px]:gap-2" role="group" aria-label={t('subjects.colors')}>
          {SubjectAppearanceSchema.shape.color.options.map((color) => {
            const label = t(`subjects.color.${color}`);
            const active = value.color === color;
            return (
              <button
                key={color}
                type="button"
                className="focus-ring grid h-9 w-9 place-items-center rounded-full hover:bg-subtle"
                aria-label={label}
                title={label}
                aria-pressed={active}
                onClick={() => onChange({ ...value, color })}
              >
                <span
                  data-subject-color={color}
                  className={cn(
                    'grid h-6 w-6 place-items-center rounded-full bg-[var(--subject-art)] text-white',
                    active && 'ring-2 ring-[var(--subject-art)] ring-offset-2 ring-offset-surface',
                  )}
                >
                  {active && <Check size={13} strokeWidth={3} aria-hidden />}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </fieldset>
  );
}
