import {
  BarChart3,
  Brain,
  Boxes,
  BookOpenText,
  Globe2,
  Info,
  Settings2,
  type LucideIcon,
} from 'lucide-react';
import type { TranslationFunction } from '@/lib/i18n/translator';
import { messages } from '@/lib/i18n/messages';
import packageJson from '../../../package.json';

export const APP_VERSION = packageJson.version;
export const SETTINGS_SECTIONS = {
  general: ['language', 'workspace'],
  appearance: ['reading'],
  personalization: ['reader-profile'],
  models: ['models', 'agents'],
  web: ['web-search'],
  usage: ['usage'],
  about: ['about'],
} as const;
export type CategoryId = keyof typeof SETTINGS_SECTIONS;
export const DEFAULT_CATEGORY: CategoryId = 'general';

const icons: Record<CategoryId, LucideIcon> = {
  general: Settings2,
  appearance: BookOpenText,
  personalization: Brain,
  models: Boxes,
  web: Globe2,
  usage: BarChart3,
  about: Info,
};

export const SETTINGS_CATEGORY_DEFINITIONS = (Object.keys(SETTINGS_SECTIONS) as CategoryId[]).map((id) => ({
  id,
  icon: icons[id],
  labelKey: `settings.category.${id}.label` as const,
  descriptionKey: `settings.category.${id}.description` as const,
  keywords: `settings.keywords.${id}` as const,
}));

/** 仅索引静态双语文案，不读取或检索个人输入、密钥、模型账号等运行时内容。 */
export function getSettingsCategories(t: TranslationFunction, query = '') {
  const words = query.trim().toLowerCase().split(/\s+/);
  return SETTINGS_CATEGORY_DEFINITIONS.filter(({ labelKey, keywords }) => {
    const text = Object.values(messages)
      .map((catalog) => catalog[labelKey] + ' ' + catalog[keywords])
      .join(' ')
      .toLowerCase();
    return words.every((word) => text.includes(word));
  }).map(({ id, icon, labelKey, descriptionKey }) => ({
    id,
    icon,
    label: t(labelKey),
    description: t(descriptionKey),
  }));
}
export type SettingsCategory = ReturnType<typeof getSettingsCategories>[number];

/** 只有明确匹配子页签的搜索才跳转，清空搜索时保留当前页签。 */
export function modelTabForSearch(query: string) {
  const word = query.trim().toLowerCase();
  if (!word) return;
  if (Object.values(messages).some(m =>
    [m['settings.category.automation.label'], m['settings.keywords.automation']].join(' ').toLowerCase().includes(word)
  )) return 'automation';
  if (/oauth|cli|api|codex|claude|连接|授权|登录|订阅|connection|login|plan|subscription/.test(word)) return 'connections';
}
