// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FullMap } from '@/components/dashboard/full-map';
import { MiniGraphView } from '../mini-graph-view';

const request = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => request }));

afterEach(() => {
  cleanup();
  request.mockReset();
});

it.each(['full', 'mini'])('%s 图谱区分请求失败和空数据，能原地重试', async (variant) => {
  const data = { nodes: [], edges: [] };
  request.mockResolvedValueOnce(Response.json(data, { status: 503 }))
    .mockResolvedValueOnce(Response.json(data));
  const onClose = vi.fn();
  render(variant === 'full' ? <FullMap currentSlug="a" onClose={onClose} /> : <MiniGraphView />);
  const failure = await screen.findByRole('alert');
  expect(screen.queryByText('No connections yet')).toBeNull();
  if (variant === 'full') {
    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(failure)).toBe(true);
    // 绝对定位的错误层只能覆盖画布，不能拦截顶栏的退出按钮。
    const close = screen.getByRole('button', { name: 'Close fullscreen (Esc)' });
    expect(failure.closest('.relative')?.contains(close)).toBe(false);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
    expect(dialog.contains(document.activeElement)).toBe(true);
  }
  fireEvent.click(within(failure).getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('No connections yet')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
});
