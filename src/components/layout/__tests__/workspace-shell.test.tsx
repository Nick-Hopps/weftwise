// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useUIStore } from '@/stores/ui-store';
import { Shell } from '../shell';

const pathname = vi.hoisted(() => vi.fn(() => '/'));
vi.mock('next/navigation', () => ({ usePathname: pathname, useRouter: () => ({}) }));
vi.mock('../ask-ai-floating-panel', () => ({ AskAiFloatingPanel: () => null }));
vi.mock('../ingest-pill', () => ({ IngestPill: () => null }));
vi.mock('../subject-switcher', () => ({ SubjectSwitcher: () => null }));
vi.mock('../context-panel-context-tab', () => ({ ContextPanelContextTab: ({ slug }: {slug:string}) => <div>Related to {slug}</div> }));

beforeEach(() => {
  useUIStore.setState({ ...useUIStore.getInitialState(), currentSubjectId: 'one' });
  pathname.mockReturnValue('/');
});
afterEach(cleanup);

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, staleTime: Infinity } } });
  client.setQueryData(['pages', 'one'], [{ slug: '概念', path: 'wiki/general/概念.md', title: 'Concept', tags: [] },
    { slug: 'index', title: 'Index', path: 'wiki/general/index.md', tags: ['meta'] }]);
  client.setQueryData(['sources', 'one'], []);
  client.setQueryData(['lint-latest', 'one'], { bySeverity: { critical: 3 } });
  render(<QueryClientProvider client={client}><Shell>Article</Shell></QueryClientProvider>);
}

it('探索和主题管理直接可达，桌面折叠不改变移动抽屉或已调宽度', () => {
  setup();
  expect(screen.getByRole('link', { name: 'Explore' }).getAttribute('aria-current')).toBe('page');
  expect(screen.getByRole('link', { name: 'Subjects' }).getAttribute('href')).toBe('/subjects');
  fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize sidebar' }), { key: 'ArrowRight' });
  expect(useUIStore.getState().sidebarWidth).toBe(280);
  fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
  expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull();
  expect(useUIStore.getState().sidebarOpen).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
  expect(screen.getByRole('separator', { name: 'Resize sidebar' }).getAttribute('aria-valuenow')).toBe('280');
});

it('顶栏同时说明搜索的是页面和默认范围，点击打开搜索', () => {
  setup();
  const search = screen.getByRole('button', { name: 'Open search (Ctrl+K)' });
  expect(within(search).getByText('Search pages…')).toBeTruthy();
  expect(within(search).getByText('All subjects')).toBeTruthy();
  fireEvent.click(search);
  expect(useUIStore.getState().commandPaletteOpen).toBe(true);
});

it('移动抽屉可用 Esc 关闭，打开设置时同步关闭抽屉', () => {
  setup();
  const toggle = screen.getByRole('button', { name: 'Open navigation' });
  fireEvent.click(toggle);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(useUIStore.getState().sidebarOpen).toBe(false);
  fireEvent.click(toggle);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Open settings' }));
  expect(useUIStore.getState().settingsDialogOpen).toBe(true);
  expect(useUIStore.getState().sidebarOpen).toBe(false);
});

it('编辑和阅读使用真实页面身份，中文深链接的侧栏、面包屑和检查器一致', () => {
  pathname.mockReturnValue('/wiki/edit/' + encodeURIComponent('概念'));
  useUIStore.setState({ contextPanelOpen: true });
  setup();
  expect(screen.getByRole('link', { name: 'Concept' }).getAttribute('aria-current')).toBe('page');
  const crumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
  expect(crumb.textContent).toContain('Concept');
  expect(crumb.textContent).toContain('Editing');
  expect(screen.getByText('Related to 概念')).toBeTruthy();
});

it('管理页面不再显示原始 URL 路径', () => {
  pathname.mockReturnValue('/health');
  setup();
  expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).textContent).toBe('Health');
});

it('侧栏普通页面、索引和探索入口不受另一标签页更改 cookie 的影响', () => {
  useUIStore.setState({ currentSubjectSlug: 'first' });
  setup();
  for (const [name, path] of [['Concept', '/wiki/概念'], ['Index', '/wiki/index'], ['Explore', '/']]) {
    const link = screen.getByRole('link', { name });
    expect(decodeURI(link.getAttribute('href')!)).toBe(path + '?s=first');
  }
});
