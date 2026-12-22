import { describe, expect, it } from 'vitest';
import { createI18n } from '@/lib/i18n/translator';
import { shortcut } from '@/lib/workspace-shortcuts';
import { buildPaletteCommands, matchCommands, parseCommandQuery } from '@/lib/command-items';

const en = createI18n('en');
const zh = createI18n('zh-CN');
const build = (i18n = en) => buildPaletteCommands(i18n.t, (id) => shortcut(id, false).display);

describe('快捷指令目录', () => {
  it('覆盖 8 条工作台指令，区分路由跳转与界面动作', () => {
    const commands = build();
    expect(commands.map((command) => command.id)).toEqual([
      'ingest',
      'subjects',
      'health',
      'history',
      'tasks',
      'settings',
      'shortcuts',
      'theme',
    ]);
    expect(commands.find((command) => command.id === 'ingest')).toMatchObject({
      href: '/ingest',
      shortcut: 'Ctrl+I',
    });
    expect(commands.find((command) => command.id === 'subjects')).toMatchObject({ href: '/subjects' });
    expect(commands.find((command) => command.id === 'health')).toMatchObject({ href: '/health' });
    expect(commands.find((command) => command.id === 'history')).toMatchObject({ href: '/history' });
    expect(commands.find((command) => command.id === 'tasks')).toMatchObject({ href: '/tasks' });
    expect(commands.find((command) => command.id === 'settings')).toMatchObject({
      action: 'settings',
      shortcut: 'Ctrl+,',
    });
    expect(commands.find((command) => command.id === 'shortcuts')).toMatchObject({
      action: 'shortcuts',
      shortcut: 'Ctrl+/',
    });
    expect(commands.find((command) => command.id === 'theme')).toMatchObject({ action: 'theme' });
    expect(commands.find((command) => command.id === 'theme')?.shortcut).toBeUndefined();
  });

  it('标题与说明随界面语言切换，关键词支持中英文交叉匹配', () => {
    expect(build(en).find((command) => command.id === 'ingest')?.title).toBe('New ingest');
    expect(build(zh).find((command) => command.id === 'ingest')?.title).toBe('新建采集');
    expect(matchCommands(build(en), '采集').map((command) => command.id)).toContain('ingest');
    expect(matchCommands(build(zh), 'ingest').map((command) => command.id)).toContain('ingest');
    expect(matchCommands(build(en), 'HEALTH').map((command) => command.id)).toEqual(['health']);
    expect(matchCommands(build(zh), '明暗').map((command) => command.id)).toEqual(['theme']);
    expect(matchCommands(build(en), '')).toHaveLength(8);
    expect(matchCommands(build(en), 'not-a-command')).toEqual([]);
  });

  it('仅以 > 开头进入指令模式，其余输入保持页面搜索', () => {
    expect(parseCommandQuery('>')).toEqual({ mode: 'command', term: '' });
    expect(parseCommandQuery('  > health ')).toEqual({ mode: 'command', term: 'health' });
    expect(parseCommandQuery('health')).toEqual({ mode: 'search' });
    expect(parseCommandQuery('a > b')).toEqual({ mode: 'search' });
    expect(parseCommandQuery('')).toEqual({ mode: 'search' });
  });
});
