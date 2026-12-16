import { useI18n } from '@/components/i18n-provider';
import type { MessageKey } from '@/lib/i18n/messages';
import React from 'react';
import {
  BookOpen,
  CircleHelp,
  Image,
  Info,
  Layers3,
  Lightbulb,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';

const LABELS: Record<string, MessageKey> = {
  intuition: 'reader.callout.intuition',
  example: 'reader.callout.example',
  quiz: 'reader.callout.quiz',
  background: 'reader.callout.background',
  pitfall: 'reader.callout.pitfall',
  note: 'reader.callout.note',
  tip: 'reader.callout.tip',
  warning: 'reader.callout.warning',
};

const CALLOUT_ICONS: Record<string, LucideIcon> = {
  intuition: Lightbulb,
  example: BookOpen,
  quiz: CircleHelp,
  background: Layers3,
  diagram: Image,
  pitfall: TriangleAlert,
};

export function CalloutIcon({ type }: { type: string }) {
  const { t } = useI18n();
  const label = Object.hasOwn(LABELS, type) ? t(LABELS[type]) : type;
  const Icon = Object.hasOwn(CALLOUT_ICONS, type) ? CALLOUT_ICONS[type] : Info;
  return (
    <span className="callout-icon" data-callout-icon={type} data-label={label} role="img" aria-label={label}>
      <Icon focusable="false" />
    </span>
  );
}
