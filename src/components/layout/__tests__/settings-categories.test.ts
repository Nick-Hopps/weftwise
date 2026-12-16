import { describe, expect, it } from 'vitest';
import {
  APP_VERSION,
  DEFAULT_CATEGORY,
  SETTINGS_CATEGORY_DEFINITIONS,
  SETTINGS_SECTIONS,
  getSettingsCategories,
} from '../settings-categories';
import { createI18n } from '@/lib/i18n/translator';
import packageJson from '../../../../package.json';

describe('设置分类信息架构', () => {
  it('版本号读取 package.json', () => {
    expect(APP_VERSION).toBe(packageJson.version);
  });

  it('八个一级入口默认进入 General', () => {
    expect(DEFAULT_CATEGORY).toBe('general');
    expect(SETTINGS_CATEGORY_DEFINITIONS.map((category) => category.id)).toEqual([
      'general',
      'appearance',
      'personalization',
      'models',
      'automation',
      'web',
      'usage',
      'about',
    ]);
  });

  it('按当前界面语言生成分类文案', () => {
    const en = getSettingsCategories(createI18n('en').t);
    const zh = getSettingsCategories(createI18n('zh-CN').t);

    expect(en.map(({ label }) => label)).toEqual([
      'General',
      'Appearance & reading',
      'Personalization',
      'AI & models',
      'Automation',
      'Web search',
      'Usage',
      'About',
    ]);
    expect(zh.map(({ label }) => label)).toEqual([
      '通用',
      '外观与阅读',
      '个性化',
      'AI 与模型',
      '自动化',
      '联网搜索',
      '用量统计',
      '关于织识',
    ]);
  });

  it('将原有设置完整收纳到八个入口中', () => {
    expect(SETTINGS_SECTIONS).toEqual({
      general: ['language', 'workspace'],
      appearance: ['reading'],
      personalization: ['reader-profile'],
      automation: ['agents'],
      web: ['web-search'],
      about: ['about'],
      models: ['models'],
      usage: ['usage'],
    });
  });
});
