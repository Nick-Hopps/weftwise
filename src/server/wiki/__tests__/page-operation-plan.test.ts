import { beforeEach, describe, expect, it, vi } from 'vitest';

const txMocks = vi.hoisted(() => ({
  captureSubjectMutationEpoch: vi.fn(() => 0),
  createChangeset: vi.fn((jobId: string, subject: { id: string; slug: string }, entries: unknown[]) => ({
    id: `cs-${jobId}`, jobId, subjectId: subject.id, subjectSlug: subject.slug, entries,
    preHead: '', postHead: null, status: 'pending',
  })),
  validateChangeset: vi.fn(() => ({ valid: true, errors: [] as string[], warnings: [] as string[] })),
  applyChangeset: vi.fn(async (changeset: { id: string }) => ({ ...changeset, status: 'applied' })),
}));
vi.mock('../wiki-transaction', () => txMocks);

const gitMocks = vi.hoisted(() => ({ getVaultHead: vi.fn(async () => 'head-1') }));
vi.mock('../../git/git-service', () => gitMocks);

const storeMocks = vi.hoisted(() => {
  const readPage = (_subjectSlug: string, slug: string) => {
    if (slug === 'missing') return null;
    return {
      frontmatter: {
        title: slug === 'notes' ? 'Notes' : 'Page A',
        created: '2020-01-01T00:00:00.000Z',
        updated: '2020-01-01T00:00:00.000Z',
        tags: ['old'],
        sources: [],
      },
      body: slug === 'notes' ? 'See [[Page A]].' : 'old body',
    };
  };
  return { readPage, readPageInSubject: vi.fn(readPage) };
});
vi.mock('../wiki-store', () => storeMocks);

const repoMocks = vi.hoisted(() => ({
  getAllPages: vi.fn(() => [{ slug: 'page-a' }]),
  getBacklinks: vi.fn(() => [] as Array<{ subjectId: string; slug: string }>),
}));
vi.mock('../../db/repos/pages-repo', () => repoMocks);

import {
  applyPatchEdits,
  applyPlannedPageOperation,
  planPageCreate,
  planPageDelete,
  planPagePatch,
  planPageUpdate,
} from '../page-operation-plan';

const subject = {
  id: 's1', slug: 'general', name: 'General', description: '', augmentationLevel: 'standard',
  createdAt: '', updatedAt: '',
} as const;
const effectiveAt = '2026-07-11T00:00:00.000Z';

beforeEach(() => {
  vi.clearAllMocks();
  gitMocks.getVaultHead.mockResolvedValue('head-1');
  storeMocks.readPageInSubject.mockImplementation(storeMocks.readPage);
  txMocks.validateChangeset.mockReturnValue({ valid: true, errors: [], warnings: [] });
  repoMocks.getAllPages.mockReturnValue([{ slug: 'page-a' }]);
  repoMocks.getBacklinks.mockReturnValue([]);
});

describe('页面操作 planner', () => {
  it('create 只生成稳定 changeset/diff，不 apply', async () => {
    const plan = await planPageCreate('job-1', subject, {
      title: 'Page A', body: 'new body', tags: ['query-answer'], effectiveAt,
    });

    expect(plan).toMatchObject({
      operation: 'create', preHead: 'head-1',
      affectedPages: [{ slug: 'page-a-2', action: 'create' }],
      resultHint: { createdSlug: 'page-a-2' },
    });
    expect(plan.diff).toContain('--- /dev/null');
    expect(plan.diff).toContain('+++ b/wiki/general/page-a-2.md');
    expect(plan.diff).toContain('2026-07-11T00:00:00.000Z');
    expect(plan.diff).toContain('query-answer');
    expect(plan.diff).toContain('sources: []');
    expect(txMocks.applyChangeset).not.toHaveBeenCalled();
  });

  it('update 改标题时把 backlink 重写纳入同一规划', async () => {
    repoMocks.getBacklinks.mockReturnValue([{ subjectId: 's1', slug: 'notes' }]);
    const plan = await planPageUpdate('job-2', subject, {
      slug: 'page-a', title: 'Page Alpha', body: 'new body', effectiveAt,
    });

    expect(plan.affectedPages).toEqual([
      { slug: 'page-a', action: 'update' },
      { slug: 'notes', action: 'update' },
    ]);
    expect(plan.resultHint.referencesUpdated).toBe(1);
    expect(plan.diff).toContain('[[Page Alpha]]');
    expect(txMocks.applyChangeset).not.toHaveBeenCalled();
  });

  it('patch 与 delete 生成预览，apply 时才传 expectedPreHead', async () => {
    const patch = await planPagePatch('job-3', subject, {
      slug: 'page-a', edits: [{ oldString: 'old body', newString: 'new body' }], effectiveAt,
    });
    expect(patch.operation).toBe('patch');
    expect(patch.resultHint).toMatchObject({ updatedSlug: 'page-a', appliedEdits: 1 });
    expect(patch.diff).toContain('-old body');
    expect(patch.diff).toContain('+new body');
    expect(gitMocks.getVaultHead).toHaveBeenCalledTimes(1);

    const deletion = await planPageDelete('job-4', subject, { slug: 'page-a', effectiveAt });
    expect(gitMocks.getVaultHead).toHaveBeenCalledTimes(2);
    expect(deletion.diff).toContain('+++ /dev/null');
    expect(txMocks.applyChangeset).not.toHaveBeenCalled();

    await applyPlannedPageOperation(deletion);
    expect(txMocks.applyChangeset).toHaveBeenCalledWith(
      deletion.changeset,
      undefined,
      { expectedPreHead: 'head-1' },
    );
  });

  it('patch 仍要求 oldString 唯一命中', () => {
    expect(() => applyPatchEdits('x x', [{ oldString: 'x', newString: 'y' }]))
      .toThrow(/matches 2 locations/);
  });

  it('patch source 只读一次，diff before 不混入随后版本', async () => {
    let sourceReads = 0;
    storeMocks.readPageInSubject.mockImplementation((subjectSlug, slug) => {
      const doc = storeMocks.readPage(subjectSlug, slug);
      if (slug !== 'page-a' || !doc) return doc;
      sourceReads += 1;
      return sourceReads === 1 ? doc : { ...doc, body: 'CONCURRENT BODY' };
    });

    const plan = await planPagePatch('job-snapshot', subject, {
      slug: 'page-a', edits: [{ oldString: 'old body', newString: 'new body' }], effectiveAt,
    });
    expect(sourceReads).toBe(1);
    expect(plan.diff).toContain('-old body');
    expect(plan.diff).toContain('+new body');
    expect(plan.diff).not.toContain('CONCURRENT BODY');
  });
});

describe('update 携带 vault 资产（并入正文的例图转存）', () => {
  it('assets 展开成辅助资产 entry，路径由 plan 层拼装', async () => {
    const plan = await planPageUpdate('job-asset', subject, {
      slug: 'page-a',
      body: 'new body\n\n![图](/api/assets/general/card-abc.png)',
      effectiveAt,
      assets: [{ filename: 'card-abc.png', contentBase64: 'AAAA' }],
    });

    expect(plan.affectedPages).toEqual([{ slug: 'page-a', action: 'update' }]);
    const entries = plan.changeset.entries;
    expect(entries).toHaveLength(2);
    expect(entries[1]).toEqual({
      action: 'create',
      path: 'assets/general/card-abc.png',
      content: 'AAAA',
      contentEncoding: 'base64',
      auxiliary: true,
      auxiliaryKind: 'asset',
      assetFor: 'page-a',
    });
  });

  it('不传 assets 时 changeset 与今日逐字一致', async () => {
    const plan = await planPageUpdate('job-no-asset', subject, {
      slug: 'page-a', body: 'new body', effectiveAt,
    });
    expect(plan.changeset.entries).toHaveLength(1);
    expect(plan.changeset.entries[0]).toMatchObject({ action: 'update', path: 'wiki/general/page-a.md' });
    expect(plan.changeset.entries[0]).not.toHaveProperty('auxiliary');
  });

  it('资产校验不通过时 plan 抛错（不放行非法文件名）', async () => {
    txMocks.validateChangeset.mockReturnValue({
      valid: false, errors: ['[assets/general/bad.svg] Auxiliary asset path is invalid'], warnings: [],
    });
    await expect(planPageUpdate('job-bad-asset', subject, {
      slug: 'page-a', body: 'new body', effectiveAt,
      assets: [{ filename: 'bad.svg', contentBase64: 'AAAA' }],
    })).rejects.toThrow(/Auxiliary asset path is invalid/);
  });
});
