import { describe, expect, it } from 'vitest';
import { consumedUrlSlug, decideBootstrapSubject } from '@/lib/subject-bootstrap';

const A = { id: 'id-a', slug: 'a', name: 'A' };
const B = { id: 'id-b', slug: 'b', name: 'B' };
const GENERAL = { id: 'id-g', slug: 'general', name: 'General' };
const subjects = [GENERAL, A, B];

describe('decideBootstrapSubject', () => {
  it('首次挂载：URL ?s= 深链接覆盖持久化选择', () => {
    expect(
      decideBootstrapSubject({
        subjects,
        current: { id: B.id, slug: B.slug },
        urlSlug: A.slug,
        lastAppliedUrlSlug: undefined,
      }),
    ).toEqual({ id: A.id, slug: A.slug });
  });

  it('切换 subject 后 URL 尚未更新：不得用过期的 ?s= 把 store 改回去', () => {
    // 复现：在 /wiki/x?s=a 上切到 B，store 先变 B，导航未提交 URL 仍是 ?s=a。
    expect(
      decideBootstrapSubject({
        subjects,
        current: { id: B.id, slug: B.slug },
        urlSlug: A.slug,
        lastAppliedUrlSlug: A.slug,
      }),
    ).toBeNull();
  });

  it('URL ?s= 真实变化（跨主题深链接）：store 跟随', () => {
    expect(
      decideBootstrapSubject({
        subjects,
        current: { id: A.id, slug: A.slug },
        urlSlug: B.slug,
        lastAppliedUrlSlug: A.slug,
      }),
    ).toEqual({ id: B.id, slug: B.slug });
  });

  it('持久化的 subject 已在服务端删除：回退 general', () => {
    expect(
      decideBootstrapSubject({
        subjects,
        current: { id: 'gone', slug: 'gone' },
        urlSlug: null,
        lastAppliedUrlSlug: null,
      }),
    ).toEqual({ id: GENERAL.id, slug: GENERAL.slug });
  });

  it('无 ?s= 且持久化选择有效：no-op', () => {
    expect(
      decideBootstrapSubject({
        subjects,
        current: { id: A.id, slug: A.slug },
        urlSlug: null,
        lastAppliedUrlSlug: null,
      }),
    ).toBeNull();
  });

  it('subjects 为空：no-op', () => {
    expect(
      decideBootstrapSubject({
        subjects: [],
        current: { id: null, slug: 'general' },
        urlSlug: 'a',
        lastAppliedUrlSlug: undefined,
      }),
    ).toBeNull();
  });

  it('?s= 指向不存在的 subject：忽略，按持久化选择', () => {
    expect(
      decideBootstrapSubject({
        subjects,
        current: { id: A.id, slug: A.slug },
        urlSlug: 'nope',
        lastAppliedUrlSlug: undefined,
      }),
    ).toBeNull();
  });

  it('从无 ?s= 的页 Back 回到深链接页：?s= 由 null 变为有值，store 跟随', () => {
    expect(
      decideBootstrapSubject({
        subjects,
        current: { id: B.id, slug: B.slug },
        urlSlug: A.slug,
        lastAppliedUrlSlug: null,
      }),
    ).toEqual({ id: A.id, slug: A.slug });
  });

  it('持久化 id 匹配但 slug 已改名：重写为服务端规范 slug', () => {
    expect(
      decideBootstrapSubject({
        subjects,
        current: { id: A.id, slug: 'old-a' },
        urlSlug: null,
        lastAppliedUrlSlug: null,
      }),
    ).toEqual({ id: A.id, slug: A.slug });
  });
});

describe('consumedUrlSlug', () => {
  it('?s= 命中列表：记为已消费', () => {
    expect(consumedUrlSlug(subjects, A.slug, undefined)).toBe(A.slug);
  });

  it('无 ?s=：记为 null', () => {
    expect(consumedUrlSlug(subjects, null, A.slug)).toBeNull();
  });

  it('?s= 未命中列表：保持上次值，待列表补齐后仍能识别为变化', () => {
    // 复现：新建 subject 后在 subjects 缓存过期窗口内深链接进入，
    // 首次 ?s= 找不到；若此时记账，列表补齐后 urlChanged 恒为 false，store 永远追不上。
    const prev = consumedUrlSlug(subjects, 'brand-new', A.slug);
    expect(prev).toBe(A.slug);
    const later = [...subjects, { id: 'id-n', slug: 'brand-new', name: 'New' }];
    expect(
      decideBootstrapSubject({
        subjects: later,
        current: { id: A.id, slug: A.slug },
        urlSlug: 'brand-new',
        lastAppliedUrlSlug: prev,
      }),
    ).toEqual({ id: 'id-n', slug: 'brand-new' });
  });
});
