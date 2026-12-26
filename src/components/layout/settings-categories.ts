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
import { messages, type MessageKey } from '@/lib/i18n/messages';
import { WebSearchProviderSchema } from '@/lib/contracts';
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

const catalogs = Object.values(messages);
const searchProviders = WebSearchProviderSchema.options.map(id => `settings.web.service.${id}` as const);
const modelTabs = {
  automation: ['settings.category.automation.label', 'settings.keywords.automation'],
  routes: ['settings.models.routes', 'settings.keywords.routes'],
  connections: ['settings.models.accounts', 'settings.keywords.models'],
} as const;
export type ModelTab = keyof typeof modelTabs;
const tabs = Object.keys(modelTabs) as ModelTab[];

function matches(query: string, keys: readonly MessageKey[]) {
  const text = catalogs.flatMap((catalog) => keys.map((key) => catalog[key])).join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

/** 仅索引静态双语文案，不读取或检索个人输入、密钥、模型账号等运行时内容。 */
export function getSettingsCategories(t: TranslationFunction, query = '') {
  return SETTINGS_CATEGORY_DEFINITIONS.filter(({ id, labelKey, keywords }) => {
    const keys = id === 'models' ? Object.values(modelTabs).flat() : [keywords];
    if (id === 'web') return matches(query, [labelKey, keywords, ...searchProviders]);
    return matches(query, [labelKey, ...keys]);
  }).map(({ id, icon, labelKey, descriptionKey }) => ({
    id,
    icon,
    label: t(labelKey),
    description: t(descriptionKey),
  }));
}
export type SettingsCategory = ReturnType<typeof getSettingsCategories>[number];

/** 子页签与分类共用同一份双语索引。清空搜索时保留当前页签。 */
export function modelTabForSearch(query: string) {
  if (!query.trim()) return;
  return tabs.find((tab) => matches(query, modelTabs[tab]));
}
