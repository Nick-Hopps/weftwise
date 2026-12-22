// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useContext, useLayoutEffect } from 'react';
import { useUIStore } from '@/stores/ui-store';
import { Shell } from '../shell';
import { ReaderLayoutContext } from '../workspace-layout';
import { ShortcutsDialog } from '../shortcuts-dialog';
import { SettingsDialog } from '../settings-dialog';
import { CommandPalette } from '@/components/search/command-palette';
import { workspaceKeys, shortcut, matchShortcut } from '@/lib/workspace-shortcuts';
import { I18nProvider } from '@/components/i18n-provider';

const path = vi.hoisted(() => vi.fn(() => '/wiki/article'));
const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ usePathname: path, useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock('../ask-ai-floating-panel', () => ({ AskAiFloatingPanel: () => null }));
vi.mock('../context-panel-context-tab', () => ({ ContextPanelContextTab: () => null }));
const edit = vi.fn();
function Article({ comparing, stale }: { comparing: boolean; stale: boolean }) {
  const report = useContext(ReaderLayoutContext);
  useLayoutEffect(() => {
    report({ slug: 'article', subjectSlug: stale ? 'old' : 'ml', comparing });
    return () => report(null);
  }, [report, comparing, stale]);
  return (
    <>
      <button data-article-edit="" onClick={edit}>
        Edit target
      </button>
      <input data-testid="field" />
      <textarea data-testid="textarea" />
      <select data-testid="select" />
      <div contentEditable suppressContentEditableWarning>
        <strong data-testid="rich">Text</strong>
      </div>
      <span role="textbox" data-testid="custom" />
    </>
  );
}
function mount(comparing = false, stale = false) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, staleTime: Infinity } } });
  client.setQueryData(['sources', 'one'], []);
  client.setQueryData(['reading-progress-list', 'one'], { items: [], continuing: [] });
  client.setQueryData(['subjects'], [{ id: 'one', slug: 'ml', name: 'Machine learning' }]);
  client.setQueryData(['pages', 'one'], [{ slug: 'article', title: 'Article', tags: [] }]);
  return render(
    <QueryClientProvider client={client}>
      <Shell>
        <Article comparing={comparing} stale={stale} />
      </Shell>
      <SettingsDialog />
      <ShortcutsDialog />
      <CommandPalette />
    </QueryClientProvider>,
  );
}
const press = (key: string, options: KeyboardEventInit = {}, target: EventTarget = window) =>
  fireEvent.keyDown(target as HTMLElement, { key, ctrlKey: key !== 'Escape', ...options });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const setPlatform = (value: string) => vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(value);
beforeEach(() => {
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({})),
  );
  setPlatform('Win32');
  path.mockReturnValue('/wiki/article');
  useUIStore.setState({ ...useUIStore.getInitialState(), currentSubjectId: 'one', currentSubjectSlug: 'ml' });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each([true, false])(
  '平台 apple=%s 速查与实际组合相同，没有重复绑定或覆盖浏览器的文件、下载、书签栏和开发工具',
  (apple) => {
    const used = new Set<string>();
    for (const id of workspaceKeys) {
      const spec = shortcut(id, apple);
      expect(used.has(spec.aria)).toBe(false);
      used.add(spec.aria);
      const e = new KeyboardEvent('keydown', {
        key: spec.key,
        shiftKey: spec.shift,
        ctrlKey: !apple && id !== 'escape',
        metaKey: apple && id !== 'escape',
      });
      expect(matchShortcut(e, apple)).toBe(id);
    }
    expect(used.size).toBe(12);
    for (const binding of [
      'Control+O',
      'Meta+O',
      'Control+J',
      'Meta+Shift+B',
      'Control+Shift+B',
      'Control+Shift+I',
      'Meta+Shift+I',
      'Control+E',
      'Meta+,',
    ])
      expect(used.has(binding)).toBe(false);
  },
);
it('输入、IME、AltGr、重复、双修饰键和已处理事件不被工作台接管', () => {
  mount();
  for (const target of ['field', 'textarea', 'select', 'rich', 'custom'])
    expect(press('k', {}, screen.getByTestId(target))).toBe(true);
  for (const input of [
    { isComposing: true },
    { keyCode: 229 },
    { repeat: true },
    { metaKey: true },
    { altKey: true },
    { ctrlKey: false, metaKey: true },
  ])
    expect(press('k', input)).toBe(true);
  const handled = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true });
  handled.preventDefault();
  act(() => {
    window.dispatchEvent(handled);
  });
  expect(useUIStore.getState().commandPaletteOpen).toBe(false);
  expect(press('i', { repeat: true })).toBe(true);
  expect(press('Enter', { shiftKey: true }, screen.getByTestId('textarea'))).toBe(true);
  expect(useUIStore.getState().askAiOpen).toBe(false);
  expect(push).not.toHaveBeenCalled();
});
it('检索、切换、采集和 AI 有单一路径，弹层不穿透，搜索关闭可立即重开', () => {
  mount();
  const entry = button('Open search (Ctrl+K)');
  expect(entry.getAttribute('aria-keyshortcuts')).toBe('Control+K');
  entry.focus();
  expect(press('k')).toBe(false);
  let input = within(screen.getByRole('dialog')).getByRole('combobox');
  expect(document.activeElement).toBe(input);
  expect(press('i')).toBe(true);
  expect(press('Escape', { repeat: true }, input)).toBe(true);
  expect(press('Escape', { keyCode: 229 }, input)).toBe(true);
  expect(useUIStore.getState().commandPaletteOpen).toBe(true);
  press('Escape', {}, input);
  expect(document.activeElement).toBe(entry);
  press('k', { shiftKey: true });
  input = within(screen.getByRole('dialog')).getByRole('combobox');
  expect(document.activeElement).toBe(input);
  press('Escape', { isComposing: true }, input);
  expect(within(screen.getByRole('dialog')).getByRole('combobox')).toBe(input);
  press('Escape', {}, input);
  expect(document.activeElement).toBe(button(/Switch subject/));
  press('i');
  expect(push).toHaveBeenCalledTimes(1);
  expect(push).toHaveBeenCalledWith('/ingest');
  press('Enter', { shiftKey: true });
  expect(useUIStore.getState().askAiOpen).toBe(true);
});
it('Mac 菜单、行内提示和速查一致。设置内二层弹窗逐层回焦', async () => {
  setPlatform('MacIntel');
  mount();
  expect(button(/Open search/).getAttribute('aria-keyshortcuts')).toBe('Meta+K');
  const entry = button('Open settings');
  entry.focus();
  const mod = { ctrlKey: false, metaKey: true };
  expect(press(',', mod)).toBe(true);
  expect(press('<', { ...mod, shiftKey: true, code: 'Comma' })).toBe(false);
  const open = await screen.findByRole('button', { name: 'View shortcuts' });
  open.focus();
  fireEvent.click(open);
  const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
  expect(within(dialog).getByText('⌘K')).toBeTruthy();
  expect(dialog.querySelectorAll('kbd')).toHaveLength(workspaceKeys.length);
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(press('b', mod)).toBe(true);
  press('Escape', { repeat: true });
  press('Escape', { keyCode: 229 });
  expect(useUIStore.getState().shortcutsDialogOpen).toBe(true);
  press('Escape');
  expect(useUIStore.getState().shortcutsDialogOpen).toBe(false);
  expect(document.activeElement).toBe(open);
  press('Escape');
  expect(document.activeElement).toBe(entry);
  press('/', mod);
  expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
});
it('专注和助手保持互斥，Esc 先关闭速查，编辑沿用文章按钮，保存只在编辑器有效', () => {
  mount();
  const mode = () => document.querySelector('[data-workspace-mode]')?.getAttribute('data-workspace-mode');
  const ui = useUIStore.getState;
  press('b');
  expect(ui().desktopCollapsed).toBe(true);
  press('b');
  expect(ui().desktopCollapsed).toBe(false);
  press('\\');
  expect(ui().desktopContextOpen).toBe(false);
  press('f', { shiftKey: true });
  expect(mode()).toBe('focus');
  press('/');
  press('Escape');
  expect(mode()).toBe('focus');
  press('Escape', { keyCode: 229 });
  expect(mode()).toBe('focus');
  press('Escape', { repeat: true });
  expect(mode()).toBe('focus');
  press('Escape');
  expect(mode()).toBe('standard');
  expect(ui().desktopContextOpen).toBe(false);
  press('e', { shiftKey: true });
  expect(edit).toHaveBeenCalledTimes(1);
  expect(press('s')).toBe(true);
});
it.each(['split', 'stale', 'other', 'phone'])('%s 不抢占不可用阅读命令', (state) => {
  if (state === 'phone') vi.stubGlobal('innerWidth', 390);
  if (state === 'other') path.mockReturnValue('/tasks');
  mount(state === 'split', state === 'stale');
  expect(press('f', { shiftKey: true })).toBe(true);
  expect(document.querySelector('[data-workspace-mode]')?.getAttribute('data-workspace-mode')).toBe('standard');
  if (state === 'split') expect(press('b')).toBe(true);
  if (state === 'other' || state === 'stale') {
    expect(press('e', { shiftKey: true })).toBe(true);
    expect(press('\\')).toBe(true);
    expect(edit).not.toHaveBeenCalled();
  }
});

it('主页只触发一次快捷采集', () => {
  path.mockReturnValue('/');
  mount();
  press('i');
  expect(push.mock.calls).toEqual([['/ingest']]);
});

it('快捷键速查底部说明桌面双击空白处唤起问 AI（中英文）', () => {
  useUIStore.setState({ shortcutsDialogOpen: true });
  const view = render(<ShortcutsDialog />);
  const enDialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
  expect(enDialog.textContent).toMatch(/double-click/i);
  expect(enDialog.textContent).toMatch(/desktop/i);
  expect(enDialog.textContent).toMatch(/ask ai/i);
  view.unmount();
  render(
    <I18nProvider initialLocale="zh-CN">
      <ShortcutsDialog />
    </I18nProvider>,
  );
  const zhDialog = screen.getByRole('dialog');
  expect(zhDialog.textContent).toContain('桌面端');
  expect(zhDialog.textContent).toContain('双击');
  expect(zhDialog.textContent).toContain('问 AI');
});
