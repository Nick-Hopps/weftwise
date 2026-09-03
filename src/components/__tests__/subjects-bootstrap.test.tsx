// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';

// Node ≥22 自带实验性 globalThis.localStorage（未给 --localstorage-file 时值为 undefined），
// vitest 的 jsdom 环境不覆盖已存在的全局键，于是 jsdom 的 localStorage 没被复制进来，
// zustand persist 拿到 undefined 的 storage。store 模块加载前先装一个内存实现。
vi.hoisted(() => {
  const data = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => {
      data.delete(k);
    },
    setItem: (k, v) => {
      data.set(k, String(v));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage,
    configurable: true,
    writable: true,
  });
});

// 受控的「已提交 URL」：测试逐步推进 ?s=，模拟导航先后落地。
let searchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useSearchParams: () => searchParams,
}));

import { SubjectsBootstrap } from '@/components/providers';

const A = { id: 'id-a', slug: 'a', name: 'A' };
const B = { id: 'id-b', slug: 'b', name: 'B' };
const subjects = [A, B];

function mount() {
  const client = new QueryClient();
  client.setQueryData(['subjects'], subjects);
  // 每次新建元素：复用同一个 JSX 对象会让 React 按引用相等直接 bail-out，不重渲染子树。
  const ui = () => (
    <QueryClientProvider client={client}>
      <SubjectsBootstrap />
    </QueryClientProvider>
  );
  const r = render(ui());
  return { rerender: () => r.rerender(ui()) };
}

function current() {
  const s = useUIStore.getState();
  return { id: s.currentSubjectId, slug: s.currentSubjectSlug };
}

describe('SubjectsBootstrap 时序', () => {
  beforeEach(() => {
    searchParams = new URLSearchParams('s=a');
    useUIStore.getState().setCurrentSubject({ id: A.id, slug: A.slug });
  });
  afterEach(cleanup);

  it('切换 subject：store 先变、URL 后到，中间态不得被旧 ?s= 拉回', () => {
    const { rerender } = mount();
    expect(current()).toEqual({ id: A.id, slug: A.slug });

    // ① useSwitchSubject 先同步写 store；此时导航未提交，?s= 仍为 a。
    act(() => useUIStore.getState().setCurrentSubject({ id: B.id, slug: B.slug }));
    expect(current()).toEqual({ id: B.id, slug: B.slug });

    // ② 导航落地，?s= 变为 b：与 store 一致，保持 B。
    searchParams = new URLSearchParams('s=b');
    act(() => rerender());
    expect(current()).toEqual({ id: B.id, slug: B.slug });

    // ③ Back 回到 ?s=a 的页：真实深链接变化，store 跟随回 A。
    searchParams = new URLSearchParams('s=a');
    act(() => rerender());
    expect(current()).toEqual({ id: A.id, slug: A.slug });
  });

  it('首次挂载：?s= 深链接覆盖持久化选择', () => {
    searchParams = new URLSearchParams('s=b');
    mount();
    expect(current()).toEqual({ id: B.id, slug: B.slug });
  });
});
