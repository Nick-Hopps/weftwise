// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { useWikiGraph } from '../use-wiki-graph';

const { push, request, cy } = vi.hoisted(() => ({
  push: vi.fn(),
  request: vi.fn(),
  cy: {
    on: vi.fn(), destroy: vi.fn(), batch: vi.fn(), nodes: () => [],
    layout: () => ({ one: vi.fn(), run: vi.fn() }),
  },
}));
vi.mock('cytoscape', () => ({ default: () => cy }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => request }));
vi.mock('@/lib/theme/read-theme-vars', () => ({ readGraphTheme: () => ({}) }));

beforeEach(() => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  request.mockResolvedValueOnce(Response.json({
    nodes: [{ id: 'a', label: 'A', linkCount: 0 }], edges: [],
  }));
});

afterEach(() => {
  cleanup();
  request.mockReset();
  vi.clearAllMocks();
  useUIStore.setState(useUIStore.getInitialState());
});

async function setup() {
  const onNavigate = vi.fn();
  const host = { current: document.createElement('div') };
  const { result } = renderHook(() => useWikiGraph(host, 'a', 'page', onNavigate));
  await waitFor(() => expect(cy.on).toHaveBeenCalledWith('tap', 'node', expect.any(Function)));
  const tap = () => cy.on.mock.calls.find(([name]) => name === 'tap')![2]({ target: { id: () => 'a' } });
  return { result, tap, onNavigate };
}

it('点击结构节点使用当前主题地址并收起全图，证据模式只选中节点', async () => {
  const { result, tap, onNavigate } = await setup();
  request.mockResolvedValueOnce(Response.json({ masteryBySlug: {} }));
  await act(() => result.current.setMode('mastery'));
  act(tap);
  expect(result.current.selectedSlug).toBe('a');
  expect(push).not.toHaveBeenCalled();
  expect(onNavigate).not.toHaveBeenCalled();
  act(() => result.current.resetMode());
  act(tap);
  expect(onNavigate).toHaveBeenCalledOnce();
  expect(push).toHaveBeenCalledWith('/wiki/a?s=ml');
});

it('关闭全图后晚到的掌握度请求不会把阅读页锁在证据模式', async () => {
  const { result } = await setup();
  let resolve!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>((done) => { resolve = done; }));
  const loading = result.current.setMode('mastery');
  act(() => result.current.resetMode());
  await act(async () => {
    resolve(Response.json({ masteryBySlug: {} }));
    await loading;
  });
  expect(result.current.mode).toBe('structure');
  expect(result.current.masteryDist).toBeNull();
});

it('全屏点结构节点先预览，不直接切走阅读页面', async () => {
  const { result, onNavigate } = await setup();
  act(() => cy.on.mock.calls.find(([name]) => name === 'tap')![2]({
    target: { id: () => 'a', hasClass: (name: string) => name === 'fullscreen-title' },
  }));
  expect(result.current.selectedSlug).toBe('a');
  expect(onNavigate).not.toHaveBeenCalled();
});
