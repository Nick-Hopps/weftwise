'use client';

import { BookOpen, BrainCircuit, Check, Feather, Globe, Leaf, Music, Orbit, Shapes } from 'lucide-react';
import { DEFAULT_SUBJECT_APPEARANCE, type SubjectAppearance, SubjectAppearanceSchema } from '@/lib/contracts';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';
import { IconButton } from '@/components/ui/icon-button';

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
    <fieldset disabled={disabled} className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">{t('subjects.appearance')}</legend>
      <div className="flex items-center gap-3">
        <SubjectBadge subject={value} size="lg" />
        <div className="w-full min-w-0 max-w-[284px] space-y-1">
          <div
            className="grid grid-cols-4 justify-items-center gap-1 min-[448px]:grid-cols-8"
            role="group"
            aria-label={t('subjects.icons')}
          >
            {SubjectAppearanceSchema.shape.icon.options.map((icon) => {
              const Icon = icons[icon];
              const label = t(`subjects.icon.${icon}`);
              return (
                <IconButton
                  key={icon}
                  type="button"
                  aria-label={label}
                  title={label}
                  aria-pressed={value.icon === icon}
                  onClick={() => onChange({ ...value, icon })}
                  className="h-8 w-8 rounded-md aria-pressed:bg-accent-subtle aria-pressed:text-accent-strong"
                >
                  <Icon aria-hidden />
                </IconButton>
              );
            })}
          </div>
          <div
            className="grid grid-cols-6 justify-items-center gap-0.5 min-[448px]:flex min-[448px]:gap-1"
            role="group"
            aria-label={t('subjects.colors')}
          >
            {SubjectAppearanceSchema.shape.color.options.map((color) => {
              const label = t(`subjects.color.${color}`);
              return (
                <button
                  key={color}
                  type="button"
                  className="focus-ring grid h-8 w-8 place-items-center rounded-full hover:bg-subtle"
                  aria-label={label}
                  title={label}
                  aria-pressed={value.color === color}
                  onClick={() => onChange({ ...value, color })}
                >
                  <span
                    data-subject-color={color}
                    className="grid h-[22px] w-[22px] place-items-center rounded-full bg-[var(--subject-art)] text-white"
                  >
                    {value.color === color && <Check size={14} strokeWidth={3} aria-hidden />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </fieldset>
  );
}
