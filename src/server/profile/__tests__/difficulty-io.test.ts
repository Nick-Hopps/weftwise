import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let prev: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'difficulty-io-'));
  prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = prev;
  rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const subjectsRepo = await import('../../db/repos/subjects-repo');
  const difficultyRepo = await import('../../db/repos/difficulty-repo');
  const evidenceRepo = await import('../../db/repos/evidence-repo');
  const { buildPageDifficulties } = await import('../difficulty-io');
  const subjectId = subjectsRepo.create({ slug: 'dio-subj', name: 'S' }).id;
  return { difficultyRepo, evidenceRepo, buildPageDifficulties, subjectId };
}

describe('buildPageDifficulties（先验 ⊕ 证据读时派生，D-4 接线）', () => {
  it('无先验行时返回空数组', async () => {
    const { buildPageDifficulties, subjectId } = await setup();
    expect(buildPageDifficulties(subjectId, 'p1')).toEqual([]);
  });

  it('零证据时 effective 等于先验', async () => {
    const { difficultyRepo, buildPageDifficulties, subjectId } = await setup();
    difficultyRepo.upsertPriors(subjectId, [
      { conceptKey: 'tbn', label: 'TBN 基', pageSlug: 'p1', prior: 'medium', explainForms: ['derivation'], note: null },
    ]);
    const rows = buildPageDifficulties(subjectId, 'p1');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ concept: 'TBN 基', difficulty: 'medium', explainForms: ['derivation'] });
  });

  it('页级 strong 负向证据达到阈值时抬档（SD2：按页聚合）', async () => {
    const { difficultyRepo, evidenceRepo, buildPageDifficulties, subjectId } = await setup();
    difficultyRepo.upsertPriors(subjectId, [
      { conceptKey: 'tbn', label: 'TBN 基', pageSlug: 'p1', prior: 'medium', explainForms: [], note: null },
    ]);
    evidenceRepo.appendEvidence({ userId: 'local', subjectId, slug: 'p1', kind: 'quiz-wrong' });
    evidenceRepo.appendEvidence({ userId: 'local', subjectId, slug: 'p1', kind: 'selection-ask' });

    const rows = buildPageDifficulties(subjectId, 'p1');
    expect(rows[0].difficulty).toBe('high'); // medium + escalate-1
  });

  it('他页证据不影响本页派生', async () => {
    const { difficultyRepo, evidenceRepo, buildPageDifficulties, subjectId } = await setup();
    difficultyRepo.upsertPriors(subjectId, [
      { conceptKey: 'tbn', label: 'TBN 基', pageSlug: 'p1', prior: 'low', explainForms: [], note: null },
    ]);
    evidenceRepo.appendEvidence({ userId: 'local', subjectId, slug: 'other', kind: 'quiz-wrong' });
    evidenceRepo.appendEvidence({ userId: 'local', subjectId, slug: 'other', kind: 'quiz-wrong' });

    expect(buildPageDifficulties(subjectId, 'p1')[0].difficulty).toBe('low');
  });
});
