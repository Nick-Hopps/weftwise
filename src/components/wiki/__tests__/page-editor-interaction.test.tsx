// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { PageEditor } from '../page-editor';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const request = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => request }));
vi.mock('../md-editor', () => ({
  MdEditor: ({ value, onChange }: { value: string; onChange: (raw: string) => void }) =>
    <textarea value={value} onChange={(e) => onChange(e.target.value)} />,
}));
vi.mock('../deferred-editor-preview', () => ({ DeferredEditorPreview: () => null }));

beforeEach(() => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'study' });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(['page-detail', 'one', 'alpha'], { title: 'Alpha', raw: 'Original' });
  client.setQueryData(['pages', 'one'], []);
  request.mockImplementation(async (url, init) => {
    if (init?.method === 'PUT') return Response.json({});
    return Response.json(url === '/api/pages' ? [] : { title: 'Alpha', raw: 'Updated' });
  });
  render(<QueryClientProvider client={client}><PageEditor slug="alpha" /></QueryClientProvider>);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('只在内容发生变化后提示未保存，刷新和取消均保留确认', () => {
  const preventUnload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const editor = screen.getByRole('textbox');
  expect(preventUnload()).toBe(false);
  fireEvent.change(editor, { target: { value: 'Updated' } });
  expect(screen.getByRole('status').textContent).toContain('Unsaved');
  expect(preventUnload()).toBe(true);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(confirm).toHaveBeenCalledOnce();
  expect(router.push).not.toHaveBeenCalled();
  fireEvent.change(editor, { target: { value: 'Original' } });
  expect(preventUnload()).toBe(false);
  expect(screen.queryByText('Unsaved changes')).toBeNull();
});

it.each(['ctrlKey', 'metaKey'])('编辑区 %s+S 复用保存路径，忽略输入法和空白正文', async (modifier) => {
  const editor = screen.getByRole('textbox');
  const shortcut = { key: 's', [modifier]: true };
  fireEvent.keyDown(editor, shortcut);
  fireEvent.change(editor, { target: { value: ' ' } });
  fireEvent.keyDown(editor, shortcut);
  fireEvent.change(editor, { target: { value: 'Updated' } });
  fireEvent.keyDown(editor, { ...shortcut, isComposing: true });
  fireEvent.keyDown(editor, { ...shortcut, repeat: true });
  expect(request).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(editor, shortcut)).toBe(false);
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/wiki/alpha?s=study'));
  const saves = request.mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(saves).toHaveLength(1);
  expect(JSON.parse(saves[0][1].body)).toEqual({ content: 'Updated', subjectId: 'one' });
});

it('提交期间继续输入不会被上一份保存结果带离编辑页', async () => {
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve; }));
  const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: 'Updated' } });
  fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
  await waitFor(() => expect(request).toHaveBeenCalled());
  fireEvent.change(editor, { target: { value: 'Updated again' } });
  await act(async () => { finish(Response.json({})); });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false));
  expect(router.push).not.toHaveBeenCalled();
  expect(editor.value).toBe('Updated again');
  expect(screen.getByRole('status').textContent).toContain('Unsaved');
  fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
  await waitFor(() => expect(router.push).toHaveBeenCalledOnce());
  const saves = request.mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(saves.map(([,init]) => JSON.parse(init.body).content)).toEqual(['Updated', 'Updated again']);
});
