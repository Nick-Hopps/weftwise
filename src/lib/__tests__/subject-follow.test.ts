import { describe, expect, it } from 'vitest';
import { decidePageSubjectSync, isRememberablePagePath } from '@/lib/subject-follow';

const A = { id: 'id-a', slug: 'a' };
const B = { id: 'id-b', slug: 'b' };

describe('decidePageSubjectSync', () => {
  it('页面 subject 与 store 相同：no-op，不抖 cookie', () => {
    expect(decidePageSubjectSync({ page: A, current: A })).toBeNull();
  });

  it('页面 subject 与 store 不同：store 跟随页面', () => {
    expect(decidePageSubjectSync({ page: B, current: A })).toEqual(B);
  });

  it('store 尚未初始化（id 为 null）：store 跟随页面', () => {
    expect(decidePageSubjectSync({ page: B, current: { id: null, slug: 'general' } })).toEqual(B);
  });

  it('id 相同但 slug 已改名：重写为页面自报的规范 slug', () => {
    expect(decidePageSubjectSync({ page: A, current: { id: A.id, slug: 'old-a' } })).toEqual(A);
  });
});

describe('isRememberablePagePath', () => {
  it('阅读页与来源页可记账', () => {
    expect(isRememberablePagePath('/wiki/foo')).toBe(true);
    expect(isRememberablePagePath('/wiki/a/b')).toBe(true);
    expect(isRememberablePagePath('/sources/abc')).toBe(true);
  });

  it('编辑页不记账——恢复记忆页不应落到编辑器', () => {
    expect(isRememberablePagePath('/wiki/edit/foo')).toBe(false);
  });

  it('其余路由不记账', () => {
    expect(isRememberablePagePath('/')).toBe(false);
    expect(isRememberablePagePath('/health')).toBe(false);
  });
});
