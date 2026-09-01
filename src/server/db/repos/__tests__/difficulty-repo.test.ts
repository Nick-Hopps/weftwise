import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let prev: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'difficulty-repo-'));
  prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = prev;
  rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const subjectsRepo = await import('../subjects-repo');
  const difficultyRepo = await import('../difficulty-repo');
  const subjectId = subjectsRepo.create({ slug: 'diff-subj', name: 'S' }).id;
  return { difficultyRepo, subjectsRepo, subjectId };
}

const row = (conceptKey: string, over: Record<string, unknown> = {}) => ({
  conceptKey,
  label: conceptKey.toUpperCase(),
  pageSlug: 'page-a',
  prior: 'medium' as const,
  explainForms: ['worked-example' as const],
  note: null,
  ...over,
});

describe('difficulty-repo', () => {
  it('upsertPriors 后可按 subject 读回，字段完整', async () => {
    const { difficultyRepo, subjectId } = await setup();
    difficultyRepo.upsertPriors(subjectId, [
      row('eigenvalue', { prior: 'high', explainForms: ['derivation', 'diagram'], note: '抽象' }),
      row('vector', { prior: 'low', pageSlug: 'page-b' }),
    ]);

    const rows = difficultyRepo.listBySubject(subjectId);
    expect(rows).toHaveLength(2);
    const eig = rows.find((r) => r.conceptKey === 'eigenvalue')!;
    expect(eig.prior).toBe('high');
    expect(eig.explainForms).toEqual(['derivation', 'diagram']);
    expect(eig.note).toBe('抽象');
    expect(eig.pageSlug).toBe('page-a');
    expect(eig.source).toBe('planner');
  });

  it('同 conceptKey 再次 upsert 覆盖先验字段（幂等更新，不产生重复行）', async () => {
    const { difficultyRepo, subjectId } = await setup();
    difficultyRepo.upsertPriors(subjectId, [row('eigenvalue', { prior: 'low' })]);
    difficultyRepo.upsertPriors(subjectId, [row('eigenvalue', { prior: 'high', label: '特征值' })]);

    const rows = difficultyRepo.listBySubject(subjectId);
    expect(rows).toHaveLength(1);
    expect(rows[0].prior).toBe('high');
    expect(rows[0].label).toBe('特征值');
  });

  it('conceptKey 归一化：大小写/空白折叠成同一行', async () => {
    const { difficultyRepo, subjectId } = await setup();
    difficultyRepo.upsertPriors(subjectId, [row('Jump Flood', { prior: 'low' })]);
    difficultyRepo.upsertPriors(subjectId, [row('jump-flood', { prior: 'high' })]);

    const rows = difficultyRepo.listBySubject(subjectId);
    expect(rows).toHaveLength(1);
    expect(rows[0].conceptKey).toBe('jump-flood');
    expect(rows[0].prior).toBe('high');
  });

  it('listByPageSlugs 只返回绑定页命中的行', async () => {
    const { difficultyRepo, subjectId } = await setup();
    difficultyRepo.upsertPriors(subjectId, [
      row('a-concept', { pageSlug: 'page-a' }),
      row('b-concept', { pageSlug: 'page-b' }),
      row('unbound', { pageSlug: null }),
    ]);

    const rows = difficultyRepo.listByPageSlugs(subjectId, ['page-a']);
    expect(rows.map((r) => r.conceptKey)).toEqual(['a-concept']);
    expect(difficultyRepo.listByPageSlugs(subjectId, [])).toEqual([]);
  });

  it('非法 prior / explainForms 被拒绝', async () => {
    const { difficultyRepo, subjectId } = await setup();
    expect(() => difficultyRepo.upsertPriors(subjectId, [row('x', { prior: 'extreme' })])).toThrow();
    expect(() =>
      difficultyRepo.upsertPriors(subjectId, [row('x', { explainForms: ['vibes'] })]),
    ).toThrow();
  });

  it('删除 subject 级联清理难点行', async () => {
    const { difficultyRepo, subjectsRepo, subjectId } = await setup();
    difficultyRepo.upsertPriors(subjectId, [row('eigenvalue')]);
    subjectsRepo.deleteWithContents(subjectId);
    expect(difficultyRepo.listBySubject(subjectId)).toEqual([]);
  });
});
