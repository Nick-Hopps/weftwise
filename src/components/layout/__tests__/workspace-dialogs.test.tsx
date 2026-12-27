// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { Profiler } from 'react';
import { cleanup, render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, it, expect, vi } from 'vitest';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useUIStore } from '@/stores/ui-store';
import { SettingsDialog } from '../settings-dialog';
import { SettingsEntry } from '../settings-entry';
import { ContextPanelSheet } from '../context-panel-sheet';
import { AskAiFloatingPanel } from '../ask-ai-floating-panel';
import { JobDetailDialog } from '@/components/shared/job-detail-dialog';
import { IngestAuthDialog } from '@/app/(app)/_components/ingest-auth-dialog';
import { OverlayPortal } from '@/components/ui/overlay-portal';
import { TagGovernanceDialog } from '@/components/tags/tag-governance-dialog';
import { SubjectDialog } from '@/components/subjects/subject-dialog';

const mobilePath = vi.hoisted(() => vi.fn(() => '/wiki/page'));
vi.mock('next/navigation', () => ({ usePathname: mobilePath, useRouter: () => ({}) }));
vi.mock('../context-panel-context-tab', () => ({ ContextPanelContextTab: () => null }));
vi.mock('../settings-content', () => ({ SettingsContent: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useUIStore.setState(useUIStore.getInitialState());
});

it('手机上下文面板按 Esc 关闭', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  useUIStore.getState().openContextPanel();
  render(<ContextPanelSheet />);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(useUIStore.getState().contextPanelOpen).toBe(false);
});

it('设置和新建主题打开后获得焦点，关闭后回到原按钮', () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <button type="button">Trigger</button>
      <SettingsDialog /><SubjectDialog />
    </QueryClientProvider>,
  );
  const trigger = screen.getByText('Trigger');
  trigger.focus();
  for (const open of [
    () => useUIStore.getState().openSettingsDialog(),
    () => useUIStore.getState().openSubjectDialog({ mode: 'create' }),
  ]) {
    act(open);
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  }
});

it('设置首次加载即可取消，迟到的分包不打开窗口，重开和退出后焦点正常', async () => {
  const request = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', request);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <button type="button">Open</button>
      <SettingsEntry />
    </QueryClientProvider>,
  );
  const trigger = screen.getByText('Open');
  trigger.focus();
  act(() => useUIStore.getState().openSettingsDialog());
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(request).not.toHaveBeenCalled();
  act(() => useUIStore.getState().openSettingsDialog());
  expect(await screen.findByRole('searchbox')).toBe(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.activeElement).toBe(trigger);
});

it.each([390, 1280])('设置分包在 %i px 宽度交接时，首次绘制前就聚焦正确控件', async (width) => {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  const focused: boolean[] = [];
  render(
    <QueryClientProvider client={new QueryClient()}>
      <button type="button">Trigger</button>
      <Profiler id="settings" onRender={() => {
        const search = document.querySelector('input[type="search"]');
        if (!search) return;
        const close = search.closest('[role="dialog"]')?.querySelector('header button');
        focused.push(document.activeElement === (width < 1024 ? close : search));
      }}>
        <SettingsEntry />
      </Profiler>
    </QueryClientProvider>,
  );
  const trigger = screen.getByText('Trigger');
  const bounced = vi.fn();
  trigger.focus();
  trigger.addEventListener('focus', bounced);
  act(() => useUIStore.getState().openSettingsDialog());
  await screen.findByRole('searchbox');
  expect(focused[0]).toBe(true);
  expect(bounced).not.toHaveBeenCalled();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.activeElement).toBe(trigger);
  expect(bounced).toHaveBeenCalledTimes(1);
});

it('手机从侧栏连续两次转到设置，退出后均回到菜单入口', async () => {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  function Navigation() {
    const open = useUIStore((s) => s.sidebarOpen);
    const drawer = useDialogFocus(open);
    return (
      <>
        <button type="button" onClick={() => useUIStore.getState().toggleSidebar()}>Menu</button>
        {open && <div ref={drawer}><button type="button" data-initial-focus onClick={() => {
          useUIStore.getState().openSettingsDialog();
          useUIStore.getState().toggleSidebar();
        }}>Open settings</button></div>}
        <SettingsEntry />
      </>
    );
  }
  render(<QueryClientProvider client={new QueryClient()}><Navigation /></QueryClientProvider>);
  const menu = screen.getByText('Menu');
  menu.focus();
  const returned = vi.fn();
  menu.addEventListener('focus', returned);
  for (let i = 0; i < 2; i++) {
    fireEvent.click(menu);
    const open = screen.getByText('Open settings');
    expect(document.activeElement).toBe(open);
    fireEvent.click(open);
    await screen.findByRole('searchbox');
    expect(document.activeElement).toBe(screen.getByRole('dialog').querySelector('header button'));
    expect(returned).toHaveBeenCalledTimes(i);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(document.activeElement).toBe(menu);
    expect(returned).toHaveBeenCalledTimes(i + 1);
  }
});

it('下层弹窗没有关闭时，设置退出后仍把焦点还给下层按钮', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  function Underlay() {
    const ref = useDialogFocus(true);
    return <div ref={ref}><button type="button" data-initial-focus>Trigger</button></div>;
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Underlay />
      <SettingsEntry />
    </QueryClientProvider>,
  );
  const trigger = screen.getByText('Trigger');
  expect(document.activeElement).toBe(trigger);
  act(() => useUIStore.getState().openSettingsDialog());
  await screen.findByRole('searchbox');
  expect(trigger.closest('[inert]')).not.toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(trigger.closest('[inert]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('手机提问可以使用建议填入问题，点遮罩关闭后焦点回到入口', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <button type="button">Trigger</button>
      <AskAiFloatingPanel />
    </QueryClientProvider>,
  );
  const trigger = screen.getByText('Trigger');
  trigger.focus();
  act(() => useUIStore.getState().openAskAi());
  const field = await screen.findByRole('textbox', { name: 'Ask a question…' });
  fireEvent.click(screen.getByRole('button', { name: 'Find related concepts' }));
  expect(document.activeElement).toBe(field);
  expect((field as HTMLTextAreaElement).value).toBe('Find related concepts');
  const backdrop = screen.getByRole('dialog').previousElementSibling!;
  fireEvent.click(backdrop);
  expect(useUIStore.getState().askAiOpen).toBe(false);
  expect(document.activeElement).toBe(trigger);
});

it('任务详情挂到 body 后聚焦关闭操作，退出后还原焦点', async () => {
  const trigger = document.createElement('button');
  document.body.appendChild(trigger);
  trigger.focus();
  const onClose = vi.fn();
  const { unmount } = render(
    <QueryClientProvider client={new QueryClient()}>
      <JobDetailDialog open jobId="job-1" events={[]} status="completed" onClose={onClose} />
    </QueryClientProvider>,
  );
  const dialog = await screen.findByRole('dialog');
  expect(dialog.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledOnce();
  unmount();
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});

function motionPreferences(reduce = false) {
  const media = Object.assign(new EventTarget(), { matches: reduce });
  vi.stubGlobal('matchMedia', (query: string) => query.includes('reduced-motion') ? media : { matches: false });
  vi.stubGlobal('TransitionEvent', Event);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <button type="button">From here</button>
      <SettingsDialog /><SubjectDialog />
    </QueryClientProvider>,
  );
  screen.getByText('From here').focus();
  return media;
}

function finishFade(el: Element) {
  fireEvent(el, Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'opacity' }));
}

it('关闭立即还焦点和键盘控制，退场只保留失活画面，内层过渡不会误结束外层', () => {
  motionPreferences();
  act(() => useUIStore.getState().openSettingsDialog());
  const dialog = screen.getByRole('dialog');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(useUIStore.getState().settingsDialogOpen).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(screen.getByText('From here'));
  expect(dialog.isConnected).toBe(true);
  const layer = dialog.closest('[inert][aria-hidden=true]')!;
  expect(layer.getAttribute('data-motion-state')).toBe('closing');
  finishFade(dialog);
  expect(dialog.isConnected).toBe(true);
  finishFade(layer);
  expect(dialog.isConnected).toBe(false);
});

it('快速重开后，旧的结束事件和超时不能移除当前弹窗', () => {
  vi.useFakeTimers();
  motionPreferences();
  act(() => useUIStore.getState().openSettingsDialog());
  const layer = screen.getByRole('dialog').parentElement!;
  act(() => useUIStore.getState().closeSettingsDialog());
  expect(layer.isConnected).toBe(true);
  act(() => useUIStore.getState().openSettingsDialog());
  finishFade(layer);
  act(() => { vi.advanceTimersByTime(500); });
  expect(screen.getByRole('dialog').parentElement).toBe(layer);
  expect(layer.hasAttribute('inert')).toBe(false);
  expect(layer.contains(document.activeElement)).toBe(true);
});

it('关闭后不留可访问的表单，未收到结束事件也会移除已关闭的主题弹窗', () => {
  vi.useFakeTimers();
  motionPreferences();
  act(() => useUIStore.getState().openSubjectDialog({ mode: 'create' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(dialog.isConnected).toBe(true);
  act(() => { vi.advanceTimersByTime(400); });
  expect(dialog.isConnected).toBe(false);
});

it('跟随减少动态效果的实时切换，启用后无等待', () => {
  const media = motionPreferences();
  act(() => useUIStore.getState().openSettingsDialog());
  const first = screen.getByRole('dialog');
  act(() => useUIStore.getState().closeSettingsDialog());
  expect(first.isConnected).toBe(true);
  act(() => {
    media.matches = true;
    media.dispatchEvent(new Event('change'));
  });
  expect(first.isConnected).toBe(false);
  act(() => useUIStore.getState().openSettingsDialog());
  const second = screen.getByRole('dialog');
  act(() => useUIStore.getState().closeSettingsDialog());
  expect(second.isConnected).toBe(false);
});

it('任务详情退场期间立即注销 Escape，不重复执行关闭', () => {
  motionPreferences();
  const onClose = vi.fn();
  const client = new QueryClient();
  const view = (open: boolean) => (
    <QueryClientProvider client={client}>
      <JobDetailDialog open={open} jobId="a" events={[]} status="completed" onClose={onClose} />
    </QueryClientProvider>
  );
  const tree = render(view(true));
  const dialog = screen.getByRole('dialog');
  tree.rerender(view(false));
  expect(dialog.isConnected).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
  finishFade(dialog.parentElement!);
  expect(dialog.isConnected).toBe(false);
});

it('条件式弹窗收起后保留原展示内容，不再处理外部快捷键', () => {
  motionPreferences();
  const close = vi.fn();
  const view = (open: boolean) => (
    <OverlayPortal>
      {open && <TagGovernanceDialog sourceTag="Concept" existingTags={['Concept']}
        subjectId="one" onClose={close} onCreated={vi.fn()} />}
    </OverlayPortal>
  );
  const tree = render(view(true));
  const dialog = screen.getByRole('dialog');
  tree.rerender(view(false));
  expect(dialog.isConnected).toBe(true);
  expect(dialog.closest('[inert]')).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(close).not.toHaveBeenCalled();
  finishFade(dialog.parentElement!);
  expect(dialog.isConnected).toBe(false);
});

it('认证对话框收起时先清空敏感输入，结束后移除遮罩', () => {
  motionPreferences();
  const view = (open: boolean) => (
    <IngestAuthDialog open={open} jobId="a" onClose={vi.fn()} onAuthenticated={vi.fn()}
      challenge={open ? { challengeId: 'a', status: 401, authOrigin: 'https://example.test', sourceId: 'one' } : null} />
  );
  const tree = render(view(true));
  const dialog = screen.getByRole('dialog');
  const field = dialog.querySelector('input')!;
  fireEvent.change(field, { target: { value: 'test-only' } });
  expect(field.value).toBe('test-only');
  tree.rerender(view(false));
  expect(dialog.isConnected).toBe(true);
  expect(field.value).toBe('');
  expect(dialog.closest('[inert]')).toBeTruthy();
  finishFade(dialog.parentElement!);
  expect(dialog.isConnected).toBe(false);
});

it('问答反复打开都有过渡，隐藏后保留挂载且不进入 Tab 序列', () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: !q.includes('reduced'), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
  render(<QueryClientProvider client={new QueryClient()}><AskAiFloatingPanel /></QueryClientProvider>);
  act(() => useUIStore.getState().openAskAi());
  const surface = screen.getByRole('dialog');
  const layer = surface.parentElement!;
  act(() => useUIStore.getState().closeAskAi());
  expect(layer.getAttribute('data-motion-state')).toBe('closing');
  expect(layer.hasAttribute('inert')).toBe(true);
  finishFade(layer);
  expect(surface.isConnected).toBe(true);
  expect(layer.hidden).toBe(true);
  act(() => useUIStore.getState().openAskAi());
  expect(layer.hidden).toBe(false);
  expect(screen.getByRole('dialog')).toBe(surface);
  expect(layer.getAttribute('data-motion-state')).toBe('open');
});

it('手机检查器退场只保留视觉层，立即释放页面滚动', () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: !q.includes('reduced'), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  useUIStore.getState().openContextPanel();
  render(<ContextPanelSheet />);
  const dialog = screen.getByRole('dialog');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(dialog.isConnected).toBe(true);
  expect(dialog.hasAttribute('inert')).toBe(true);
  expect(document.body.style.overflow).not.toBe('hidden');
  finishFade(dialog);
  expect(dialog.isConnected).toBe(false);
});

it('退场动画中打开另一个标签时沿用新表单，不把上一标签的草稿带过去', () => {
  motionPreferences();
  const view = (target: string | null) => (
    <OverlayPortal>
      {target && <TagGovernanceDialog sourceTag={target} existingTags={[target]} suggestedTarget={target + ' NEW'}
        subjectId="one" onClose={vi.fn()} onCreated={vi.fn()} />}
    </OverlayPortal>
  );
  const tree = render(view('Alpha'));
  const original = screen.getByDisplayValue('Alpha NEW');
  fireEvent.change(original, { target: { value: 'draft' } });
  tree.rerender(view(null));
  tree.rerender(view('Beta'));
  expect(screen.queryByDisplayValue('draft')).toBeNull();
  expect(screen.getByDisplayValue('Beta NEW')).toBeTruthy();
});

it('桌面问答进入首帧之前已按触发点定位，不先在默认角落闪现', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  render(<QueryClientProvider client={new QueryClient()}><AskAiFloatingPanel /></QueryClientProvider>);
  act(() => useUIStore.getState().openAskAi({ x: 800, y: 100 }));
  const position = useUIStore.getState().askAiPosition;
  expect(position).not.toBeNull();
  expect(screen.getByRole('dialog').style.left).toBe(position!.x + 'px');
  expect(screen.getByRole('dialog').style.top).toBe(position!.y + 'px');
});

it('恢复有研究提纲的问答时，焦点回到普通问题并保留两处编辑', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/api/conversations/demo')) return Response.json({ messages: [] });
    if (url.includes('/api/pending-actions?')) return Response.json({ actions: [{
      actionId: 'proposal', conversationId: 'demo', kind: 'workflow', status: 'pending',
      operation: 'workflow-research-start', summary: 'Study motion', affectedPages: [], warnings: [],
      research: { brief: 'Motion', webSearch: false, webSearchConfigured: true },
    }] });
    return Response.json([]);
  }));
  useUIStore.setState({ currentSubjectId: 'demo', currentSubjectSlug: 'demo', currentConversationId: 'demo' });
  render(<QueryClientProvider client={new QueryClient()}><AskAiFloatingPanel /></QueryClientProvider>);
  act(() => useUIStore.getState().openAskAi());
  const brief = await screen.findByRole('textbox', { name: 'Research brief' });
  const question = screen.getByRole('textbox', { name: 'Ask a question…' });
  fireEvent.change(brief, { target: { value: 'Updated brief' } });
  fireEvent.change(question, { target: { value: 'My question' } });
  const draft = question as HTMLTextAreaElement;
  Object.defineProperty(draft, 'scrollHeight', { value: 220 });
  draft.setSelectionRange(draft.value.length, draft.value.length);
  const pending = brief.closest('.chat-pending')!;
  act(() => brief.focus());
  pending.setAttribute('data-keyboard-editing', '');
  act(() => useUIStore.getState().minimizeAskAi());
  fireEvent.click(screen.getByRole('button', { name: 'Restore conversation' }));
  expect(pending.hasAttribute('data-keyboard-editing')).toBe(false);
  expect(document.activeElement).toBe(question);
  await waitFor(() => expect(draft.scrollTop).toBeGreaterThan(0));
  draft.setSelectionRange(1, 5);
  draft.scrollTop = 16;
  // 面板保持打开时再次调用提问入口，也要退出提纲编辑布局。
  act(() => brief.focus());
  pending.setAttribute('data-keyboard-editing', '');
  act(() => useUIStore.getState().openAskAi());
  expect(pending.hasAttribute('data-keyboard-editing')).toBe(false);
  expect(document.activeElement).toBe(question);
  await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect([draft.selectionStart, draft.selectionEnd, draft.scrollTop]).toEqual([1, 5, 16]);
  expect(screen.getByDisplayValue('Updated brief')).toBe(brief);
  expect(screen.getByDisplayValue('My question')).toBe(question);
});

it('问答的内层菜单先收起，按一次 Esc 不会关掉外层', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: !q.includes('reduced'), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    Response.json(url.includes('/api/pages/') ? { title: 'Test', content: 'A paragraph long enough for the reference picker.' } : [])));
  useUIStore.setState({ currentSubjectId: 'demo', currentSubjectSlug: 'demo' });
  render(<QueryClientProvider client={new QueryClient()}><AskAiFloatingPanel /></QueryClientProvider>);
  act(() => useUIStore.getState().openAskAi());
  const conversation = screen.getByText('New conversation').closest('button')!;
  fireEvent.click(conversation);
  const menu = screen.getByRole('menu');
  fireEvent.keyDown(conversation, { key: 'Escape' });
  expect(useUIStore.getState().askAiOpen).toBe(true);
  expect(menu.closest('[inert]')).toBeTruthy();
  finishFade(menu);
  const reference = screen.getByRole('button', { name: 'Reference' });
  await waitFor(() => expect(reference.hasAttribute('disabled')).toBe(false));
  fireEvent.click(reference);
  const list = screen.getByText('Reference from this page');
  fireEvent.keyDown(reference, { key: 'Escape' });
  expect(useUIStore.getState().askAiOpen).toBe(true);
  expect(list.closest('[inert]')).toBeTruthy();
});

it('快速重开新建主题时重置表单，旧的退场事件不影响新输入', () => {
  motionPreferences();
  const open = () => useUIStore.getState().openSubjectDialog({ mode: 'create' });
  act(open);
  fireEvent.change(screen.getByPlaceholderText('e.g. Frontend Architecture'), { target: { value: 'Previous' } });
  const layer = screen.getByRole('dialog').parentElement!;
  act(() => useUIStore.getState().closeSubjectDialog());
  act(open);
  finishFade(layer);
  const input = screen.getByPlaceholderText('e.g. Frontend Architecture') as HTMLInputElement;
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('');
});

it('主题设置退场时重新打开同一主题，必须重新确认删除', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('TransitionEvent', Event);
  const request = vi.fn(async () => Response.json([]));
  vi.stubGlobal('fetch', request);
  const client = new QueryClient();
  client.setQueryData(['subjects'], [{
    id: 's1', slug: 'one', name: 'One', description: '', pageCount: 1, augmentationLevel: 'standard',
  }]);
  render(<QueryClientProvider client={client}><SubjectDialog /></QueryClientProvider>);
  const open = () => useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: 's1' });
  act(open);
  fireEvent.click(screen.getByRole('button', { name: 'Delete subject' }));
  expect(screen.getByRole('button', { name: 'Click again to confirm' })).toBeTruthy();
  act(() => useUIStore.getState().closeSubjectDialog());
  act(open);
  expect(screen.queryByRole('button', { name: 'Click again to confirm' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Delete subject' })).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('设备设置可在退场途中立刻结束动效，后续关闭不残留浮层', () => {
  motionPreferences();
  act(() => useUIStore.getState().openSettingsDialog());
  const first = screen.getByRole('dialog');
  act(() => useUIStore.getState().closeSettingsDialog());
  expect(first.isConnected).toBe(true);
  try {
    act(() => useUIStore.getState().setReduceMotion(true));
    expect(first.isConnected).toBe(false);
    act(() => useUIStore.getState().openSettingsDialog());
    const second = screen.getByRole('dialog');
    act(() => useUIStore.getState().closeSettingsDialog());
    expect(second.isConnected).toBe(false);
  } finally {
    document.documentElement.removeAttribute('data-reduce-motion');
  }
});

it('手机阅读助手打开时从浏览器历史返回另一篇文章，在工作主题同步前就卸下旧抽屉', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  useUIStore.getState().setCurrentSubject({ id: 'one', slug: 'first' });
  useUIStore.getState().openContextPanel();
  const panel = render(<ContextPanelSheet />);
  expect(screen.getByRole('dialog')).toBeTruthy();
  try {
    mobilePath.mockReturnValue('/wiki/other');
    panel.rerender(<ContextPanelSheet />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useUIStore.getState().contextPanelOpen).toBe(false);
    act(() => useUIStore.getState().setCurrentSubject({ id: 'two', slug: 'second' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally {
    mobilePath.mockReturnValue('/wiki/page');
  }
});
