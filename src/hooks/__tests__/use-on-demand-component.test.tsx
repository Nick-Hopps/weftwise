// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useOnDemandComponent } from '../use-on-demand-component';

afterEach(cleanup);

it('分包只在需要时加载，关闭后忽略迟到结果，首次成功后复用组件', async () => {
  const component = vi.fn(() => null);
  let finish!: () => void;
  const load = vi.fn(() => new Promise<typeof component>((resolve) => {
    finish = () => resolve(component);
  }));
  const { result, rerender } = renderHook((open) => useOnDemandComponent(open, load), { initialProps: false });
  expect(load).not.toHaveBeenCalled();
  rerender(true);
  expect(load).toHaveBeenCalledOnce();
  rerender(false);
  await act(async () => finish());
  expect(result.current.Component).toBeNull();
  rerender(true);
  await act(async () => finish());
  expect(result.current.Component).toBe(component);
  expect(component).not.toHaveBeenCalled();
  rerender(false);
  rerender(true);
  expect(result.current.Component).toBe(component);
  expect(load).toHaveBeenCalledTimes(2);
});

it('下载失败时不自动循环，点击重试即可恢复', async () => {
  const component = () => null;
  const load = vi.fn(async () => component).mockRejectedValueOnce(new Error('offline'));
  const { result, rerender } = renderHook((open) => useOnDemandComponent(open, load), { initialProps: false });
  await act(async () => rerender(true));
  expect(result.current.failed).toBe(true);
  expect(load).toHaveBeenCalledOnce();
  await act(async () => result.current.retry());
  expect(result.current.failed).toBe(false);
  expect(result.current.Component).toBe(component);
  expect(load).toHaveBeenCalledTimes(2);
});
