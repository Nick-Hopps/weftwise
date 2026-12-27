// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { IngestAuthDialog } from '@/app/(app)/_components/ingest-auth-dialog';
import { SubjectDialog } from '@/components/subjects/subject-dialog';
import { ResearchBriefDialog } from '@/components/health/research-brief-dialog';
import { ResearchCandidatesDialog } from '@/components/health/research-candidates-dialog';
import { SaveToWikiButton } from '@/components/chat/save-to-wiki-button';
import type { UrlAuthSubmissionResult } from '@/lib/ingest-auth';
import type { ResearchRunView } from '@/lib/contracts';
import { AskAiFloatingPanel } from '../ask-ai-floating-panel';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));
vi.mock('../context-panel-chat-tab', () => ({ ContextPanelChatTab: () => <textarea data-initial-focus /> }));

const request = vi.fn<typeof fetch>();
const run: ResearchRunView = {
  id: 'r', subjectId: 'one', researchJobId: 'job', origin: 'topic', lintJobId: null,
  topic: 'Motion', topics: [], queries: [], candidateSetHash: 'sample', status: 'awaiting-ingest',
  version: 1, verificationLintJobId: null, findings: [], candidates: [], approval: null,
  createdAt: '', updatedAt: '', completedAt: null, error: null,
};

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('TransitionEvent', Event);
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.stubGlobal('fetch', request.mockReset().mockImplementation(async () => Response.json([])));
  useUIStore.setState({ ...useUIStore.getInitialState(), currentSubjectId: 'one', currentSubjectSlug: 'first' });
});

afterEach(() => {
  fireEvent.pointerUp(window);
  cleanup();
  useUIStore.setState(useUIStore.getInitialState());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('创建请求晚于下一轮弹窗时只更新缓存，不覆盖当前主题、路由与新表单', async () => {
  const client = new QueryClient();
  let finish!: (value: Response) => void;
  request.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  render(<QueryClientProvider client={client}><SubjectDialog /></QueryClientProvider>);
  const open = () => useUIStore.getState().openSubjectDialog({ mode: 'create' });
  const input = () => screen.getByPlaceholderText('e.g. Frontend Architecture');
  act(open);
  fireEvent.change(input(), { target: { value: 'First request' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await waitFor(() => expect(request).toHaveBeenCalled());
  fireEvent.keyDown(input(), { key: 'Escape' });
  act(open);
  fireEvent.change(input(), { target: { value: 'New draft' } });
  await act(async () => { finish(Response.json({ id: 'created', name: 'First request', slug: 'created' })); });
  expect(client.getQueryData(['subjects'])).toEqual([expect.objectContaining({ id: 'created' })]);
  expect(useUIStore.getState().subjectDialog.open).toBe(true);
  expect(useUIStore.getState().currentSubjectId).toBe('one');
  expect(router.push).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('New draft')).toBeTruthy();
});

it.each(['[data-ask-ai-drag-handle]', '[data-ask-ai-resize-handle="width"]'])('关闭会终止 %s 的旧手势', (selector) => {
  const view = render(<AskAiFloatingPanel />);
  act(() => useUIStore.getState().openAskAi());
  const panel = screen.getByRole('dialog');
  const handle = view.container.querySelector(selector)!;
  fireEvent.pointerDown(handle, { button: 0, clientX: 200, clientY: 100 });
  expect(document.body.style.userSelect).toBe('none');
  fireEvent.keyDown(panel, { key: 'Escape' });
  const position = useUIStore.getState().askAiPosition;
  const width = panel.style.getPropertyValue('--ask-ai-width');
  fireEvent.pointerMove(window, { clientX: 120, clientY: 140 });
  expect(document.body.style.userSelect).toBe('');
  expect(useUIStore.getState().askAiPosition).toEqual(position);
  expect(panel.style.getPropertyValue('--ask-ai-width')).toBe(width);
});

it('系统取消指针即恢复拖拽前的页面样式', () => {
  document.body.style.cursor = 'auto';
  const view = render(<AskAiFloatingPanel />);
  act(() => useUIStore.getState().openAskAi());
  fireEvent.pointerDown(view.container.querySelector('[data-ask-ai-drag-handle]')!, { button: 0 });
  fireEvent.pointerCancel(window);
  expect(document.body.style.cursor).toBe('auto');
  expect(document.body.style.userSelect).toBe('');
  document.body.style.cursor = '';
});

function auth(id: string, close = vi.fn()) {
  return <IngestAuthDialog open jobId="job"
    challenge={{ challengeId: id, authOrigin: 'https://' + id + '.example.test', sourceId: id, status: 401 }}
    onClose={close} onAuthenticated={vi.fn()} />;
}

it('持续打开时更换认证目标也会清空输入，不能把上一份内容送给另一条来源', () => {
  const tree = render(auth('one'));
  const field = () => screen.getByRole('dialog').querySelector('input')!;
  fireEvent.change(field(), { target: { value: 'test-only' } });
  expect(field().value).toBe('test-only');
  tree.rerender(auth('two'));
  expect(field().value).toBe('');
  fireEvent.submit(field().closest('form')!);
  expect(request).not.toHaveBeenCalled();
});

it('提纲生成失败晚于键盘布局时，补滚当前编辑区，保留已输入的文字', () => {
  const view = (generating: boolean) => <ResearchBriefDialog brief="My draft" generating={generating}
    generationError={generating ? null : 'failed'} confirming={false}
    onBriefChange={vi.fn()} onConfirm={vi.fn()} onClose={vi.fn()} />;
  const tree = render(view(true));
  const area = screen.getByRole('textbox') as HTMLTextAreaElement;
  const body = area.parentElement!;
  Object.defineProperties(body, { clientHeight: { value: 340 }, scrollHeight: { value: 540 } });
  body.getBoundingClientRect = () => new DOMRect(0, 56, 340, 340);
  area.getBoundingClientRect = () => new DOMRect(8, 184 - body.scrollTop, 320, 278);
  area.focus();
  area.setSelectionRange(area.value.length, area.value.length);
  tree.rerender(view(false));
  expect(body.scrollTop).toBe(74);
  expect(document.activeElement).toBe(area);
  expect(area.value).toBe('My draft');
  body.scrollTop = 0;
  tree.rerender(view(false));
  expect(body.scrollTop).toBe(0);
  // 失败提示到达前末行已可见，即使没收到手势事件也不该反向拉回输入区顶部。
  tree.rerender(view(true));
  body.scrollTop = 200;
  tree.rerender(view(false));
  expect(body.scrollTop).toBe(200);
});

it.each(['整窗底部', '正文底部', '整窗开头', '正文开头', '继续输入'])('提纲失败前已手动滚动到%s，保留用户当前操作位置', (mode) => {
  const view = (generating: boolean) => <ResearchBriefDialog brief="My draft" generating={generating}
    generationError={generating ? null : 'failed'} confirming={false}
    onBriefChange={vi.fn()} onConfirm={vi.fn()} onClose={vi.fn()} />;
  const tree = render(view(true));
  const area = screen.getByRole('textbox') as HTMLTextAreaElement;
  const scroll = mode.startsWith('整窗') ? screen.getByRole('dialog') : area.parentElement!;
  let extra = 0;
  Object.defineProperties(scroll, { clientHeight: { value: 340 }, scrollHeight: { get: () => 540 + extra } });
  scroll.getBoundingClientRect = () => new DOMRect(0, 56, 340, 340);
  area.getBoundingClientRect = () => new DOMRect(8, 150 + extra - scroll.scrollTop, 320, 278);
  area.focus();
  area.setSelectionRange(area.value.length, area.value.length);
  scroll.scrollTop = 40;
  if (mode.startsWith('整窗')) fireEvent.touchMove(scroll);
  else fireEvent.wheel(scroll);
  scroll.scrollTop = mode.endsWith('底部') ? 200 : 0;
  fireEvent.scroll(scroll);
  if (mode === '继续输入') fireEvent.keyDown(area, { key: 'a' });
  extra = 34;
  tree.rerender(view(false));
  expect(scroll.scrollTop).toBe(mode.endsWith('底部') ? 234 : mode === '继续输入' ? 74 : 0);
  expect(document.activeElement).toBe(area);
  expect(area.value).toBe('My draft');
});

it('提示词弹窗接管焦点，确认中拦截退出，允许关闭时响应 Esc', () => {
  const close = vi.fn();
  const view = (confirming: boolean) => <ResearchBriefDialog brief="Study" generating={false} generationError={null} confirming={confirming}
    onBriefChange={vi.fn()} onConfirm={vi.fn()} onClose={close} />;
  const tree = render(view(false));
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  tree.rerender(view(true));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(close).not.toHaveBeenCalled();
  tree.rerender(view(false));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
});

it('候选页叠加认证时只激活顶层，Esc 和焦点逐层返回', () => {
  const closeParent = vi.fn();
  const closeChild = vi.fn();
  const view = (nested: boolean) => <>
    <ResearchCandidatesDialog run={run} onClose={closeParent} onApprove={vi.fn()} onDismiss={vi.fn()}
      onRetry={vi.fn()} acting={false} />
    {nested && auth('one', closeChild)}
  </>;
  const tree = render(view(false));
  const parent = screen.getByRole('dialog');
  const button = within(parent).getAllByRole('button')[0];
  button.focus();
  tree.rerender(view(true));
  expect(parent.closest('[inert]')).toBeTruthy();
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(closeChild).toHaveBeenCalledOnce();
  expect(closeParent).not.toHaveBeenCalled();
  tree.rerender(view(false));
  expect(parent.closest('[inert]')).toBeNull();
  expect(document.activeElement).toBe(button);
  fireEvent.keyDown(button, { key: 'Escape' });
  expect(closeParent).toHaveBeenCalledOnce();
});

it('保存回答菜单在按钮上也响应 Esc，退出后将焦点还给入口', () => {
  render(<SaveToWikiButton answer="A" citations={[]} />);
  const trigger = screen.getByRole('button');
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog');
  const cancel = within(dialog).getAllByRole('button').find((b) => !b.hasAttribute('disabled'))!;
  cancel.focus();
  fireEvent.keyDown(cancel, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('手机下拉过程中指针被系统取消会复位，不当作主动松手关闭', () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: !q.includes('reduced'), addEventListener() {}, removeEventListener() {} }));
  const tree = render(<AskAiFloatingPanel />);
  act(() => useUIStore.getState().openAskAi());
  const handle = tree.container.querySelector<HTMLElement>('[data-ask-ai-sheet-handle]')!;
  handle.setPointerCapture = vi.fn();
  fireEvent.pointerDown(handle, { button: 0, clientY: 90 });
  fireEvent.pointerMove(handle, { clientY: 290 });
  expect(screen.getByRole('dialog').style.transform).toBe('translateY(200px)');
  fireEvent.pointerCancel(handle, { clientY: 290 });
  expect(useUIStore.getState().askAiOpen).toBe(true);
  expect(screen.getByRole('dialog').style.transform).toBe('translateY(0px)');
});

it('手机下拉只跟随起始手指，第二指、系统失焦和迟到的松手不关闭问答', () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: !q.includes('reduced'), addEventListener() {}, removeEventListener() {} }));
  const tree = render(<AskAiFloatingPanel />);
  act(() => useUIStore.getState().openAskAi());
  const panel = screen.getByRole('dialog');
  const handle = tree.container.querySelector<HTMLElement>('[data-ask-ai-sheet-handle]')!;
  handle.setPointerCapture = vi.fn();
  const touch = (type: string, pointerId: number, y: number) => {
    const event = new MouseEvent(type, { button: 0, clientY: y, bubbles: true, cancelable: true });
    Object.assign(event, { pointerId, isPrimary: pointerId === 1 });
    fireEvent(handle, event);
  };
  touch('pointerdown', 1, 80);
  touch('pointermove', 1, 115);
  touch('pointerdown', 2, 50);
  touch('pointermove', 2, 240);
  expect(panel.style.transform).toBe('translateY(35px)');
  touch('pointerup', 2, 240);
  expect(panel.hasAttribute('data-dragging')).toBe(true);
  expect(useUIStore.getState().askAiOpen).toBe(true);
  fireEvent.blur(window);
  expect(panel.style.transform).toBe('translateY(0px)');
  expect(panel.hasAttribute('data-dragging')).toBe(false);
  touch('pointerup', 1, 240);
  expect(useUIStore.getState().askAiOpen).toBe(true);
  touch('pointerdown', 1, 60);
  touch('pointerup', 1, 200);
  expect(useUIStore.getState().askAiOpen).toBe(false);
  act(() => useUIStore.getState().openAskAi());
  expect(panel.style.transform).toBe('translateY(0px)');
});

it('手机手柄捕获失败时仍能移出手柄继续拖动，关闭会解除旧手势', () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: !q.includes('reduced'), addEventListener() {}, removeEventListener() {} }));
  const tree = render(<AskAiFloatingPanel />);
  act(() => useUIStore.getState().openAskAi());
  const panel = screen.getByRole('dialog');
  const handle = tree.container.querySelector<HTMLElement>('[data-ask-ai-sheet-handle]')!;
  handle.setPointerCapture = () => { throw new Error('capture failed'); };
  fireEvent.pointerDown(handle, { button: 0, clientY: 80 });
  fireEvent.pointerMove(window, { clientY: 128 });
  expect(panel.style.transform).toBe('translateY(48px)');
  act(() => useUIStore.getState().closeAskAi());
  expect(document.body.style.userSelect).toBe('');
  act(() => useUIStore.getState().openAskAi());
  fireEvent.pointerUp(window, { clientY: 220 });
  expect(useUIStore.getState().askAiOpen).toBe(true);
  expect(panel.style.transform).toBe('translateY(0px)');
});

it('手机手柄丢失捕获或切换到桌面时停止跟随，不把面板留在拖动中', () => {
  let mobile = true;
  let change!: () => void;
  vi.stubGlobal('matchMedia', (q: string) => ({
    get matches() { return mobile && !q.includes('reduced'); },
    addEventListener(_: string, listener: () => void) { if (q.includes('max-width')) change = listener; },
    removeEventListener() {},
  }));
  const tree = render(<AskAiFloatingPanel />);
  act(() => useUIStore.getState().openAskAi());
  const panel = screen.getByRole('dialog');
  const handle = tree.container.querySelector<HTMLElement>('[data-ask-ai-sheet-handle]')!;
  handle.setPointerCapture = vi.fn();
  handle.hasPointerCapture = () => true;
  handle.releasePointerCapture = vi.fn();
  fireEvent.pointerDown(handle, { button: 0, clientY: 80 });
  fireEvent.pointerMove(window, { clientY: 202 });
  fireEvent.lostPointerCapture(handle);
  expect(panel.style.transform).toBe('translateY(0px)');
  expect(handle.style.cursor).toBe('');
  fireEvent.pointerDown(handle, { button: 0, clientY: 80 });
  fireEvent.pointerMove(window, { clientY: 202 });
  mobile = false;
  act(change);
  fireEvent.pointerUp(window, { clientY: 202 });
  expect(panel.hasAttribute('data-dragging')).toBe(false);
  expect(handle.style.cursor).toBe('');
  expect(useUIStore.getState().askAiOpen).toBe(true);
  expect(panel.style.transform).toBe('');
});

it('认证目标被更换后旧提交返回，不通知下一轮表单成功', async () => {
  let release!: (result: UrlAuthSubmissionResult) => void;
  const submit = vi.fn(() => new Promise<UrlAuthSubmissionResult>((resolve) => { release = resolve; }));
  const complete = vi.fn();
  const view = (id: string) => <IngestAuthDialog open jobId="job" onSubmit={submit}
    challenge={{ challengeId: id, authOrigin: 'https://' + id + '.example.test', sourceId: id, status: 401 }}
    onClose={vi.fn()} onAuthenticated={complete} />;
  const tree = render(view('one'));
  const field = screen.getByRole('dialog').querySelector('input')!;
  fireEvent.change(field, { target: { value: 'test-only' } });
  fireEvent.submit(field.closest('form')!);
  expect(submit).toHaveBeenCalledOnce();
  tree.rerender(view('two'));
  await act(async () => { release({ jobId: 'job', status: 'pending', expiresAt: '' }); });
  expect(complete).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog').querySelector('input')!.value).toBe('');
});
