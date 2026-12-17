import { describe, expect, it } from 'vitest';

// node 环境无 localStorage——给 zustand persist 一个最小桩，避免写入告警/异常。
if (typeof (globalThis as { localStorage?: unknown }).localStorage === 'undefined') {
  const mem = new Map<string, string>();
  (globalThis as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  };
}

import { UI_STORE_VERSION, migratePersisted } from '@/stores/ui-store';

const v6 = {
  darkMode: true,
  contextPanelOpen: false,
  contextPanelTab: 'context' as const,
  sidebarWidth: 264,
  currentSubjectId: 'id-a',
  currentSubjectSlug: 'a',
  currentConversationId: 'c1',
  // 旧 bug 时期按 store 推断记账留下的污染：A 名下记了 B 的页。
  lastPageBySubject: { 'id-a': '/wiki/linear-algebra-overview' },
};

describe('ui-store 持久化迁移', () => {
  it('当前版本为 9', () => {
    expect(UI_STORE_VERSION).toBe(9);
  });

  it('v6 → 当前版本：清空 lastPageBySubject（丢掉可能被污染的记忆页），其余字段保留', () => {
    const out = migratePersisted(v6, 6);
    expect(out.lastPageBySubject).toEqual({});
    expect(out.currentSubjectId).toBe('id-a');
    expect(out.currentSubjectSlug).toBe('a');
    expect(out.currentConversationId).toBe('c1');
    expect(out.darkMode).toBe(true);
  });
});

it('v7 保留可信的主题记忆和左侧宽度，旧已打开的检查器只传给桌面', () => {
  expect(migratePersisted({ ...v6, contextPanelOpen: true }, 7)).toMatchObject({
    desktopContextOpen: true,
    lastPageBySubject: v6.lastPageBySubject,
    sidebarWidth: 264,
    currentConversationId: 'c1',
  });
  expect(migratePersisted(v6, 7)).not.toHaveProperty('contextPanelOpen');
  expect(migratePersisted(v6, 7)).toMatchObject({ desktopContextOpen: null });
});

it('v8 升级保留展开、收起、调宽、按主题会话和最近页面，旧明暗选择是显式偏好', () => {
  const old = {
    ...v6, desktopCollapsed: true, desktopContextOpen: false, contextPanelWidth: 328,
    conversationBySubject: { 'id-a': 'c1', 'id-b': 'c2' },
  };
  expect(migratePersisted(old, 8)).toMatchObject({
    desktopCollapsed: true, desktopContextOpen: false, contextPanelWidth: 328, sidebarWidth: 264,
    lastPageBySubject: old.lastPageBySubject, conversationBySubject: old.conversationBySubject,
    themeMode: 'dark', reduceMotion: false,
  });
  expect(migratePersisted({ ...old, darkMode: false }, 8)).toMatchObject({ themeMode: 'light' });
});
