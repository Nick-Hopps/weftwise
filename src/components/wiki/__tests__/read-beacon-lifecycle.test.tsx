// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { READ_DWELL_MS, usePageReadBeacon } from '../use-page-read-beacon';

const append = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-evidence', () => ({ useAppendEvidence: () => append }));

afterEach(() => { vi.useRealTimers(); });

it('可见时长达标后滚到底立即记一次，之后不再随滚动读布局', () => {
  vi.useFakeTimers();
  const el = document.createElement('div');
  const height = vi.fn(() => 1000);
  Object.defineProperties(el, { scrollHeight: { get: height }, clientHeight: { value: 500 } });
  const containerRef = { current: el };
  const { unmount } = renderHook(() => usePageReadBeacon({
    slug: 'test-long', subjectSlug: 'test', containerRef, useContainerScroll: true,
  }));
  act(() => vi.advanceTimersByTime(READ_DWELL_MS));
  expect(append).not.toHaveBeenCalled();
  el.scrollTop = 500;
  el.dispatchEvent(new Event('scroll'));
  expect(append).toHaveBeenCalledOnce();
  expect(append).toHaveBeenCalledWith({ slug: 'test-long', kind: 'page-read' });
  height.mockClear();
  el.scrollTop = 100;
  el.dispatchEvent(new Event('scroll'));
  act(() => vi.advanceTimersByTime(2000));
  expect(height).not.toHaveBeenCalled();
  unmount();
});
