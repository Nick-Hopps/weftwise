import { describe, it, expect, beforeEach } from 'vitest';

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

import { useUIStore } from '@/stores/ui-store';

describe('ui-store pendingChatReference mailbox', () => {
  beforeEach(() => {
    useUIStore.setState({
      pendingChatReference: null,
      askAiOpen: false,
      askAiAnchor: null,
      askAiAnchorMode: null,
      askAiPosition: null,
      askAiInvocationId: 0,
      contextPanelOpen: false,
      contextPanelTab: 'context',
      currentConversationId: 'conversation-old',
    });
  });

  it('askAboutSelection writes a derived ref and opens Ask AI at the selection', () => {
    useUIStore.getState().askAboutSelection(
      {
        section: 'Intro',
        text: 'hello world',
        selection: {
          quote: 'hello world',
          section: 'Intro',
          blockStart: 12,
          blockEnd: 42,
        },
      },
      { x: 320, y: 240 },
    );
    const s = useUIStore.getState();
    expect(s.pendingChatReference).toEqual({
      id: expect.stringMatching(/^sel-/),
      section: 'Intro',
      text: 'hello world',
      selection: {
        quote: 'hello world',
        section: 'Intro',
        blockStart: 12,
        blockEnd: 42,
      },
    });
    expect(s.askAiOpen).toBe(true);
    expect(s.askAiAnchor).toEqual({ x: 320, y: 240 });
    expect(s.askAiAnchorMode).toBe('selection');
    expect(s.askAiInvocationId).toBe(1);
    expect(s.currentConversationId).toBe('conversation-old');
    expect(s.contextPanelOpen).toBe(false);
  });

  it('opens from explicit entry without discarding the last dragged position', () => {
    useUIStore.getState().setAskAiPosition({ x: 480, y: 80 });
    useUIStore.getState().openAskAi();
    const state = useUIStore.getState();
    expect(state.askAiOpen).toBe(true);
    expect(state.askAiAnchor).toBeNull();
    expect(state.askAiAnchorMode).toBeNull();
    expect(state.askAiPosition).toEqual({ x: 480, y: 80 });
    expect(state.currentConversationId).toBe('conversation-old');
  });

  it('focuses the same conversation on an explicit double-click trigger', () => {
    useUIStore.getState().openAskAi({ x: 240, y: 180 });
    const first = useUIStore.getState();
    expect(first.askAiAnchor).toEqual({ x: 240, y: 180 });
    expect(first.askAiAnchorMode).toBe('trigger');
    expect(first.askAiInvocationId).toBe(1);

    useUIStore.getState().setCurrentConversation('conversation-next');
    useUIStore.getState().openAskAi({ x: 260, y: 200 });
    const second = useUIStore.getState();
    expect(second.askAiInvocationId).toBe(2);
    expect(second.currentConversationId).toBe('conversation-next');
  });

  it('drops a stale unconsumed selection on an ordinary trigger', () => {
    useUIStore.getState().askAboutSelection({ section: null, text: 'old selection' });
    useUIStore.getState().openAskAi();
    expect(useUIStore.getState().pendingChatReference).toBeNull();
  });

  it('derives a stable id for identical text', () => {
    useUIStore.getState().askAboutSelection({ section: null, text: 'same' });
    const a = useUIStore.getState().pendingChatReference?.id;
    useUIStore.getState().askAboutSelection({ section: null, text: 'same' });
    const b = useUIStore.getState().pendingChatReference?.id;
    expect(a).toBe(b);
  });

  it('consumePendingChatReference returns the value then clears it', () => {
    useUIStore.getState().askAboutSelection({ section: null, text: 'pick me' });
    const taken = useUIStore.getState().consumePendingChatReference();
    expect(taken?.text).toBe('pick me');
    expect(useUIStore.getState().pendingChatReference).toBeNull();
    expect(useUIStore.getState().consumePendingChatReference()).toBeNull();
  });
});

describe('ui-store layout defaults', () => {
  it('keeps the mobile navigation closed on first load', () => {
    expect(useUIStore.getInitialState().sidebarOpen).toBe(false);
  });
});

it('恢复布局只改本机左右栏，保留主题、记忆页和配色', () => {
  useUIStore.setState({
    desktopCollapsed: true, desktopContextOpen: false, contextPanelWidth: 352, sidebarWidth: 340,
    currentSubjectId: 'x', lastPageBySubject: { x: '/wiki/p' }, darkMode: true,
  });
  useUIStore.getState().resetDesktopLayout();
  expect(useUIStore.getState()).toMatchObject({
    sidebarWidth: 256, desktopCollapsed: false, desktopContextOpen: null, contextPanelWidth: 304,
    currentSubjectId: 'x', lastPageBySubject: { x: '/wiki/p' }, darkMode: true,
  });
});

describe('Ask AI 主题内连续性', () => {
  beforeEach(() => useUIStore.setState(useUIStore.getInitialState()));
  it('普通入口、停靠和最小化不重置会话或阅读助手偏好，关闭面板让出位置', () => {
    const ui = useUIStore.getState();
    ui.setCurrentSubject({ id: 's1', slug: 'first' });
    ui.setCurrentConversation('c1');
    ui.openAskAi();
    ui.setAskAiDocked(true);
    ui.minimizeAskAi();
    expect(useUIStore.getState()).toMatchObject({
      askAiOpen: false,
      askAiMinimized: true,
      desktopContextOpen: null,
    });
    ui.openAskAi();
    expect(useUIStore.getState()).toMatchObject({
      askAiOpen: true,
      askAiMinimized: false,
      currentConversationId: 'c1',
    });
    ui.closeAskAi();
    expect(useUIStore.getState()).toMatchObject({
      askAiOpen: false,
      askAiDocked: false,
      askAiMinimized: false,
      currentConversationId: 'c1',
    });
  });
  it('主题变化清除临时消息，返回同主题时恢复会话，明示新对话后不再恢复旧编号', () => {
    const ui = useUIStore.getState();
    const one = { id: 's1', slug: 'one' },
      two = { id: 's2', slug: 'two' };
    ui.setCurrentSubject(one);
    ui.setCurrentConversation('a');
    ui.askAboutSearch('Question');
    ui.askAboutSelection({ section: null, text: 'Quote' });
    ui.setCurrentSubject(two);
    expect(useUIStore.getState()).toMatchObject({
      askAiOpen: false,
      pendingChatQuestion: null,
      pendingChatReference: null,
      currentConversationId: null,
    });
    ui.setCurrentConversation('b');
    ui.setCurrentSubject(two);
    expect(useUIStore.getState().currentConversationId).toBe('b');
    ui.setCurrentSubject(one);
    expect(useUIStore.getState().currentConversationId).toBe('a');
    ui.setCurrentConversation(null);
    ui.setCurrentSubject(two);
    ui.setCurrentSubject(one);
    expect(useUIStore.getState().currentConversationId).toBeNull();
  });
});
