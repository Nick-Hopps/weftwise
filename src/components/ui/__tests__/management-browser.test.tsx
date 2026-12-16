// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ManagementBrowser } from '../management-browser';

const initial = [
  { id: 'a', name: 'First' },
  { id: 'b', name: 'Second' },
  { id: 'c', name: 'Third' },
];
const view = (rows = initial) => (
  <ManagementBrowser
    items={rows}
    identify={(row) => row.id}
    label="Records"
    detailLabel="Preview"
    row={(row) => <span>{row.name}</span>}
    detail={(row) => <div>Detail {row.id}</div>}
  />
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('宽屏以记录 id 保持选中，键盘和焦点同步，过滤掉选中行时回到第一条', () => {
  vi.stubGlobal('innerWidth', 1280);
  const { rerender } = render(view());
  const row = (name: string) => screen.getByRole('button', { name });
  expect(screen.getByRole('region', { name: 'Preview' }).textContent).toBe('Detail a');
  row('First').focus();
  fireEvent.keyDown(row('First'), { key: 'ArrowDown', isComposing: true });
  expect(document.activeElement).toBe(row('First'));
  fireEvent.keyDown(row('First'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(row('Second'));
  expect(row('Second').tabIndex).toBe(0);
  expect(row('First').tabIndex).toBe(-1);
  rerender(view([...initial].reverse()));
  expect(screen.getByText('Detail b')).toBeTruthy();
  fireEvent.keyDown(row('Second'), { key: 'Home' });
  expect(row('Third').getAttribute('aria-current')).toBe('true');
  fireEvent.keyDown(row('Third'), { key: 'End' });
  expect(document.activeElement).toBe(row('First'));
  rerender(view(initial.slice(1)));
  expect(screen.getByText('Detail b')).toBeTruthy();
  rerender(view([]));
  expect(screen.queryByRole('region')).toBeNull();
});

it('窄屏只渲染列表，显式打开详情，Esc 回到原行，跨断点不恢复旧抽屉', () => {
  vi.stubGlobal('innerWidth', 390);
  const { rerender } = render(view());
  expect(screen.queryByText(/Detail/)).toBeNull();
  const trigger = screen.getByRole('button', { name: 'Second' });
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: 'Preview' }).textContent).toContain('Detail b');
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  vi.stubGlobal('innerWidth', 1024);
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
  expect(screen.getByRole('region', { name: 'Preview' }).textContent).toBe('Detail b');
  vi.stubGlobal('innerWidth', 390);
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(trigger);
  rerender(view([initial[2]]));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('Detail c')).toBeNull();
});
