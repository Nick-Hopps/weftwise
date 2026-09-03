// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 见 components/__tests__/subjects-bootstrap.test.tsx：Node ≥22 的实验性 localStorage
// 遮住 jsdom 的实现，zustand persist 需要一个真正可用的 Storage。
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

import { useUIStore } from '@/stores/ui-store';
import { PageSubjectSync } from '@/components/subjects/page-subject-sync';

const A = { id: 'id-a', slug: 'a' };
const B = { id: 'id-b', slug: 'b' };

function state() {
  const s = useUIStore.getState();
  return { id: s.currentSubjectId, slug: s.currentSubjectSlug, last: s.lastPageBySubject };
}

describe('PageSubjectSync', () => {
  beforeEach(() => {
    useUIStore.setState({ lastPageBySubject: {} });
    useUIStore.getState().setCurrentSubject(A);
    window.history.replaceState(null, '', '/wiki/3d-game-development');
  });
  afterEach(cleanup);

  it('页面自报的 subject 与 store 不同：store 与 cookie 跟随页面，并按页面 subject 记账', () => {
    render(<PageSubjectSync subject={B} />);
    expect(state().id).toBe(B.id);
    expect(state().slug).toBe(B.slug);
    expect(document.cookie).toContain('wiki_subject=b');
    expect(state().last).toEqual({ [B.id]: '/wiki/3d-game-development' });
  });

  it('与 store 相同：不重复写 subject，但仍记账', () => {
    const setSpy = vi.spyOn(useUIStore.getState(), 'setCurrentSubject');
    render(<PageSubjectSync subject={A} />);
    expect(setSpy).not.toHaveBeenCalled();
    expect(state().last).toEqual({ [A.id]: '/wiki/3d-game-development' });
    setSpy.mockRestore();
  });

  it('编辑页路径不记账', () => {
    window.history.replaceState(null, '', '/wiki/edit/3d-game-development');
    render(<PageSubjectSync subject={A} />);
    expect(state().last).toEqual({});
  });

  it('页面 subject 变化（同一挂载点换页）：跟随新值', () => {
    const r = render(<PageSubjectSync subject={A} />);
    window.history.replaceState(null, '', '/wiki/linear-algebra-overview');
    act(() => r.rerender(<PageSubjectSync subject={B} />));
    expect(state().id).toBe(B.id);
    expect(state().last).toEqual({
      [A.id]: '/wiki/3d-game-development',
      [B.id]: '/wiki/linear-algebra-overview',
    });
  });
});
