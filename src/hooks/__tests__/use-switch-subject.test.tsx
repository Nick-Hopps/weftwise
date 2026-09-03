// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 必须先于 store 模块求值（ESM import 按顺序执行）；原因见该模块注释。
import '@/test/local-storage-shim';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh }),
}));

import { useUIStore } from '@/stores/ui-store';
import { useSwitchSubject } from '@/hooks/use-switch-subject';

const A = { id: 'id-a', slug: 'a' };
const B = { id: 'id-b', slug: 'b' };

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient();
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useSwitchSubject', () => {
  beforeEach(() => {
    push.mockReset();
    refresh.mockReset();
    useUIStore.setState({ lastPageBySubject: {} });
    useUIStore.getState().setCurrentSubject(A);
    window.history.replaceState(null, '', '/wiki/3d-game-development');
  });
  afterEach(cleanup);

  it('切换时不再按 store 推断记账——记账由页面自报 subject 的 PageSubjectSync 负责', () => {
    const { result } = renderHook(() => useSwitchSubject(), { wrapper });
    act(() => result.current(B));
    // 旧行为会写 { [A.id]: '/wiki/3d-game-development' }；当 store 与页面不一致时这就是污染源。
    expect(useUIStore.getState().lastPageBySubject).toEqual({});
    expect(useUIStore.getState().currentSubjectId).toBe(B.id);
  });

  it('目标 subject 有记忆页：带 ?s= 恢复；无记忆页：回仪表盘', () => {
    useUIStore.setState({ lastPageBySubject: { [B.id]: '/wiki/linear-algebra-overview' } });
    const { result } = renderHook(() => useSwitchSubject(), { wrapper });
    act(() => result.current(B));
    expect(push).toHaveBeenCalledWith('/wiki/linear-algebra-overview?s=b');

    push.mockReset();
    useUIStore.setState({ lastPageBySubject: {} });
    act(() => result.current(A));
    expect(push).toHaveBeenCalledWith('/');
  });

  it('选中的就是当前 subject：no-op', () => {
    const { result } = renderHook(() => useSwitchSubject(), { wrapper });
    act(() => result.current(A));
    expect(push).not.toHaveBeenCalled();
  });
});
