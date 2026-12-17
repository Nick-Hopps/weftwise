// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { DeviceAppearance } from '../providers';
import { prefersReducedMotion } from '../graph/graph-layout';

const state = useUIStore.getState;
const root = document.documentElement;
const dark = Object.assign(new EventTarget(), { matches: true });
const reduce = Object.assign(new EventTarget(), { matches: false });
beforeEach(() => {
  dark.matches = true;
  reduce.matches = false;
  vi.stubGlobal('matchMedia', (q: string) => (q.includes('color-scheme') ? dark : reduce));
  useUIStore.setState(useUIStore.getInitialState());
  render(<DeviceAppearance />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  root.classList.remove('dark');
  delete root.dataset.reduceMotion;
});

it('选跟随系统后实时切换。顶栏显式切换会退出跟随，保留在本机', () => {
  act(() => state().setThemeMode('system'));
  expect(root.classList.contains('dark')).toBe(true);
  expect(root.dataset.colorMode).toBe('dark');
  expect(state().darkMode).toBe(true);
  act(() => {
    dark.matches = false;
    dark.dispatchEvent(new Event('change'));
  });
  expect(state().darkMode).toBe(false);
  expect(state().themeMode).toBe('system');
  act(() => state().toggleDarkMode());
  expect(state().themeMode).toBe('dark');
  act(() => dark.dispatchEvent(new Event('change')));
  expect(root.dataset.colorMode).toBe('dark');
  expect(JSON.parse(localStorage.getItem('ui-store')!).state.themeMode).toBe('dark');
});

it('本机主动减弱与系统偏好取并集，重置布局不改动效，不镜像阅读参数', () => {
  expect(prefersReducedMotion()).toBe(false);
  act(() => state().setReduceMotion(true));
  act(() => state().resetDesktopLayout());
  expect(prefersReducedMotion()).toBe(true);
  expect(root.hasAttribute('data-reduce-motion')).toBe(true);
  const saved = JSON.parse(localStorage.getItem('ui-store')!).state;
  expect(saved.reduceMotion).toBe(true);
  expect(saved).not.toHaveProperty('readingWidth');
  act(() => {
    reduce.matches = true;
    state().setReduceMotion(false);
  });
  expect(prefersReducedMotion()).toBe(true);
  reduce.matches = false;
  expect(prefersReducedMotion()).toBe(false);
});
