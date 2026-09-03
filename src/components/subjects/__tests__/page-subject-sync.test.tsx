// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 必须先于 store 模块求值（ESM import 按顺序执行）；原因见该模块注释。
import '@/test/local-storage-shim';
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

  it('切换 subject 导航在途：旧页仍挂载时 store 先变，不得被旧页自报值拉回', () => {
    // 复现评审 C1：useSwitchSubject 先 setCurrentSubject(B) 再 router.push，旧 A 页的
    // PageSubjectSync 若因 store 变化重跑，会把 store/cookie 改回 A；B 无记忆页时
    // 落到 dashboard（不挂同步组件）后再无人纠正，用户点了 B 却什么也没发生。
    render(<PageSubjectSync subject={A} />);
    act(() => useUIStore.getState().setCurrentSubject(B));
    expect(state().id).toBe(B.id);
    expect(document.cookie).toContain('wiki_subject=b');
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
