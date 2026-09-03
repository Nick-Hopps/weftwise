import { describe, expect, it } from 'vitest';
import { locatePage, type LocatePageDeps } from '@/server/wiki/locate-page';
import type { Subject, WikiPage } from '@/lib/contracts';

const subj = (id: string, slug: string): Subject => ({
  id,
  slug,
  name: slug.toUpperCase(),
  description: '',
  augmentationLevel: 'standard',
  createdAt: '',
  updatedAt: '',
});
const GAME = subj('id-game', 'game');
const LINEAR = subj('id-linear', 'linear');
const WORLD = subj('id-world', 'world');

const page = (subjectId: string, slug: string): WikiPage => ({
  subjectId,
  slug,
  title: slug,
  path: `wiki/${subjectId}/${slug}.md`,
  summary: '',
  contentHash: '',
  tags: [],
  createdAt: '',
  updatedAt: '',
});

/** 内存版 repo：pages 按 (subjectId, slug) 存；aliases 按 subjectId 存旧→新。*/
function deps(input: {
  pages: WikiPage[];
  aliases?: Record<string, Record<string, string>>;
  subjects?: Subject[];
}): LocatePageDeps {
  const subjects = input.subjects ?? [GAME, LINEAR, WORLD];
  return {
    getPageBySlug: (subjectId, slug) =>
      input.pages.find((p) => p.subjectId === subjectId && p.slug === slug) ?? null,
    resolvePageAlias: (subjectId, slug) => input.aliases?.[subjectId]?.[slug] ?? null,
    findPageBySlugAcrossSubjects: (slug) => input.pages.filter((p) => p.slug === slug),
    getSubjectById: (id) => subjects.find((s) => s.id === id) ?? null,
  };
}

describe('locatePage', () => {
  it('当前 subject 有该页：直接命中', () => {
    const d = deps({ pages: [page(GAME.id, '3d')] });
    const r = locatePage({ slug: '3d', activeSubject: GAME, explicitSubject: false }, d);
    expect(r).toMatchObject({ kind: 'page', subject: GAME });
  });

  it('cookie subject 缺页、唯一其他 subject 拥有：回退渲染那一页（Back 回旧 URL 的场景）', () => {
    const d = deps({ pages: [page(GAME.id, '3d')] });
    const r = locatePage({ slug: '3d', activeSubject: LINEAR, explicitSubject: false }, d);
    expect(r).toMatchObject({ kind: 'page', subject: GAME, page: { subjectId: GAME.id } });
  });

  it('?s= 显式指定的 subject 缺页：即便唯一命中也不越权，渲染提示页', () => {
    const d = deps({ pages: [page(GAME.id, '3d')] });
    const r = locatePage({ slug: '3d', activeSubject: LINEAR, explicitSubject: true }, d);
    expect(r).toMatchObject({ kind: 'elsewhere', subject: LINEAR });
    expect(r.kind === 'elsewhere' && r.hints.map((h) => h.subject.id)).toEqual([GAME.id]);
  });

  it('多 subject 同名（index）：不猜，渲染提示页且 hints 排除当前 subject', () => {
    const d = deps({ pages: [page(GAME.id, 'index'), page(LINEAR.id, 'index')] });
    const r = locatePage({ slug: 'index', activeSubject: WORLD, explicitSubject: false }, d);
    expect(r.kind).toBe('elsewhere');
    expect(r.kind === 'elsewhere' && r.hints.map((h) => h.subject.id).sort()).toEqual(
      [GAME.id, LINEAR.id].sort(),
    );
  });

  it('alias 命中优先于跨 subject 回退', () => {
    const d = deps({
      pages: [page(GAME.id, 'old'), page(LINEAR.id, 'new')],
      aliases: { [LINEAR.id]: { old: 'new' } },
    });
    const r = locatePage({ slug: 'old', activeSubject: LINEAR, explicitSubject: false }, d);
    expect(r).toEqual({ kind: 'alias', canonicalSlug: 'new' });
  });

  it('任何 subject 都没有该页：missing（404）', () => {
    const d = deps({ pages: [] });
    const r = locatePage({ slug: 'nope', activeSubject: GAME, explicitSubject: false }, d);
    expect(r).toEqual({ kind: 'missing' });
  });

  it('唯一命中但拥有者 subject 已不存在：不回退，走提示页过滤后为空 → missing', () => {
    const d = deps({ pages: [page('id-ghost', '3d')], subjects: [GAME, LINEAR] });
    const r = locatePage({ slug: '3d', activeSubject: GAME, explicitSubject: false }, d);
    expect(r).toEqual({ kind: 'missing' });
  });
});
