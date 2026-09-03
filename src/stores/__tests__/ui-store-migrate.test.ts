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
  it('当前版本为 7', () => {
    expect(UI_STORE_VERSION).toBe(7);
  });

  it('v6 → v7：清空 lastPageBySubject（丢掉可能被污染的记忆页），其余字段保留', () => {
    const out = migratePersisted(v6, 6) as typeof v6;
    expect(out.lastPageBySubject).toEqual({});
    expect(out.currentSubjectId).toBe('id-a');
    expect(out.currentSubjectSlug).toBe('a');
    expect(out.currentConversationId).toBe('c1');
    expect(out.darkMode).toBe(true);
  });

  it('v7 及以后：lastPageBySubject 原样保留', () => {
    const out = migratePersisted(v6, 7) as typeof v6;
    expect(out.lastPageBySubject).toEqual(v6.lastPageBySubject);
  });
});
