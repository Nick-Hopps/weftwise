import type { MessageKey } from './i18n/messages';
import type { TranslationFunction } from './i18n/translator';
import type { ShortcutId } from './workspace-shortcuts';

export type PaletteCommandId =
  | 'ingest'
  | 'subjects'
  | 'health'
  | 'history'
  | 'tasks'
  | 'settings'
  | 'shortcuts'
  | 'theme';

export type PaletteCommandAction = 'settings' | 'shortcuts' | 'theme';

export interface PaletteCommand {
  id: PaletteCommandId;
  title: string;
  description: string;
  keywords: string[];
  href?: string;
  action?: PaletteCommandAction;
  shortcut?: string;
}

/** 指令目录是纯数据，关键词同时收录中英文与路径，方便任意界面语言下交叉检索。 */
const DEFINITIONS: {
  id: PaletteCommandId;
  href?: string;
  action?: PaletteCommandAction;
  shortcut?: ShortcutId;
  keywords: string[];
}[] = [
  {
    id: 'ingest',
    href: '/ingest',
    shortcut: 'ingest',
    keywords: ['ingest', '/ingest', 'new', 'add', 'upload', 'files', 'links', 'topic', 'research', '采集', '新建', '导入', '添加', '研究'],
  },
  {
    id: 'subjects',
    href: '/subjects',
    keywords: ['subjects', '/subjects', 'manage', 'create', 'import', 'export', '主题', '管理', '创建', '导入', '导出'],
  },
  {
    id: 'health',
    href: '/health',
    keywords: ['health', '/health', 'check', 'lint', 'broken', 'links', 'orphans', 'contradictions', '体检', '健康', '检查', '断链', '孤立', '矛盾'],
  },
  {
    id: 'history',
    href: '/history',
    keywords: ['history', '/history', 'version', 'changes', '版本', '历史', '变更'],
  },
  {
    id: 'tasks',
    href: '/tasks',
    keywords: ['tasks', '/tasks', 'task', 'center', 'jobs', 'background', 'running', '任务', '中心', '后台', '队列'],
  },
  {
    id: 'settings',
    action: 'settings',
    shortcut: 'settings',
    keywords: ['settings', '/settings', 'preferences', 'language', 'models', 'reading', '设置', '偏好', '语言', '模型'],
  },
  {
    id: 'shortcuts',
    action: 'shortcuts',
    shortcut: 'shortcuts',
    keywords: ['shortcuts', 'shortcut', 'keyboard', 'keys', '快捷键', '键盘'],
  },
  {
    id: 'theme',
    action: 'theme',
    keywords: ['theme', 'dark', 'light', 'appearance', '明暗', '主题', '深色', '浅色', '外观'],
  },
];

export function buildPaletteCommands(
  t: TranslationFunction,
  shortcutDisplay: (id: ShortcutId) => string,
): PaletteCommand[] {
  return DEFINITIONS.map(({ id, href, action, shortcut, keywords }) => ({
    id,
    title: t(`command.${id}.title` as MessageKey),
    description: t(`command.${id}.description` as MessageKey),
    keywords,
    ...(href ? { href } : {}),
    ...(action ? { action } : {}),
    ...(shortcut ? { shortcut: shortcutDisplay(shortcut) } : {}),
  }));
}

export type CommandQuery = { mode: 'command'; term: string } | { mode: 'search' };

/** 只有去掉前导空白后以 `>` 开头才进入指令模式。 */
export function parseCommandQuery(value: string): CommandQuery {
  const trimmed = value.trim();
  if (trimmed.startsWith('>')) return { mode: 'command', term: trimmed.slice(1).trim() };
  return { mode: 'search' };
}

export function matchCommands(commands: PaletteCommand[], term: string): PaletteCommand[] {
  const needle = term.trim().toLowerCase();
  if (!needle) return commands;
  return commands.filter((command) =>
    [command.title, command.description, ...command.keywords].some((text) =>
      text.toLowerCase().includes(needle),
    ),
  );
}
