// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, it, expect, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { SettingsDialog } from '../settings-dialog';
import { ContextPanelSheet } from '../context-panel-sheet';
import { AskAiFloatingPanel } from '../ask-ai-floating-panel';
import { JobDetailDialog } from '@/components/shared/job-detail-dialog';
import { SubjectDialog } from '@/components/subjects/subject-dialog';

vi.mock('next/navigation', () => ({ usePathname: () => '/wiki/page', useRouter: () => ({}) }));
vi.mock('../context-panel-context-tab', () => ({ ContextPanelContextTab: () => null }));
vi.mock('../settings-content', () => ({ SettingsContent: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
