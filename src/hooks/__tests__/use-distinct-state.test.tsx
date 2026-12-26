// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDistinctState } from '../use-distinct-state';

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: vi.fn(actual.useState) };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('在 React 入队之前拦下连续相同的值，同一批事件仍按顺序派发不同值', () => {
  // 只统计渲染次数会漏掉 React 跳过渲染后留在队列里的更新。
  const dispatch = vi.fn();
  vi.mocked(useState).mockReturnValueOnce([null, dispatch]);
  const { result } = renderHook(() => useDistinctState<string | null>(null));
  const publish = result.current[1];
  for (let i = 0; i < 600; i++) publish(null);
  expect(dispatch.mock.calls.length).toBe(0);
  for (const id of ['a', 'a', 'b', 'b', 'a', null, null]) publish(id);
  expect(dispatch).toHaveBeenCalledTimes(4);
});

it('首值只在挂载时使用，批内回到原值后仍能再次变化', () => {
  const { result, rerender } = renderHook((initial: number) => useDistinctState(initial), { initialProps: 0 });
  const publish = result.current[1];
  act(() => { publish(35); publish(0); });
  expect(result.current[0]).toBe(0);
  rerender(35);
  expect(result.current[1]).toBe(publish);
  act(() => publish(35));
  expect(result.current[0]).toBe(35);
});
