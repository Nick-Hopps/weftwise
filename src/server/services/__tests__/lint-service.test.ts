import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job, Subject } from '@/lib/contracts';

const registerMock = vi.hoisted(() => vi.fn());
const subjectsMock = vi.hoisted(() => ({ getById: vi.fn(), listSubjects: vi.fn() }));
const pagesMock = vi.hoisted(() => ({ getAllPages: vi.fn(), isMetaPage: vi.fn() }));
const deterministicMock = vi.hoisted(() => vi.fn());
const semanticMock = vi.hoisted(() => vi.fn());

vi.mock('@/server/jobs/worker', () => ({ registerHandler: registerMock }));
vi.mock('@/server/db/repos/subjects-repo', () => subjectsMock);
vi.mock('@/server/db/repos/pages-repo', () => pagesMock);
vi.mock('@/server/llm/task-router', () => ({ resolveTask: vi.fn() }));
vi.mock('@/server/services/lint-deterministic', () => ({
  runDeterministicChecksForSubject: deterministicMock,
}));
vi.mock('@/server/services/lint-semantic', () => ({
  runSemanticChecksForSubject: semanticMock,
}));

import { runLintJob } from '../lint-service';

const subject: Subject = {
  id: 'subject-1',
  slug: 'general',
  name: 'General',
  description: '',
  augmentationLevel: 'standard',
  createdAt: '2026-07-15T00:00:00.000Z',
  updatedAt: '2026-07-15T00:00:00.000Z',
};

function lintJob(params: Record<string, unknown> = { subjectId: subject.id }): Job {
  return {
    id: 'lint-discovery',
    type: 'lint',
    status: 'running',
    subjectId: subject.id,
    paramsJson: JSON.stringify(params),
    resultJson: null,
    createdAt: '2026-07-15T00:00:00.000Z',
    startedAt: '2026-07-15T00:00:01.000Z',
    completedAt: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    attemptCount: 1,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  subjectsMock.getById.mockReturnValue(subject);
  pagesMock.getAllPages.mockReturnValue([]);
  pagesMock.isMetaPage.mockReturnValue(false);
  deterministicMock.mockReturnValue([{
    type: 'orphan',
    severity: 'info',
    pageSlug: 'page-b',
    description: 'orphan',
    suggestedFix: null,
  }]);
  semanticMock.mockResolvedValue([]);
});

describe('runLintJob', () => {
  // lint 只有开放式发现一种模式：result 只回 findings，没有 mode 之类的模式标记。
  it('确定性与语义两阶段都跑，result 只携带 findings', async () => {
    const emit = vi.fn();
    const result = await runLintJob(lintJob(), emit);

    expect(semanticMock).toHaveBeenCalledWith(subject);
    expect(Object.keys(result)).toEqual(['findings']);
    expect(result.findings).toHaveLength(1);
    expect(emit.mock.calls.some(([type]) => type === 'lint:semantic:start')).toBe(true);
  });

  // 已退役的 verification 参数不再有任何特殊语义：照常跑一次开放式发现。
  it('忽略残留的 verification 参数，仍走开放式发现', async () => {
    const emit = vi.fn();
    const job = lintJob({
      subjectId: subject.id,
      verification: { baselineLintJobId: 'lint-origin', remediationJobId: 'fix-1' },
    });

    const result = await runLintJob(job, emit);

    expect(semanticMock).toHaveBeenCalledOnce();
    expect(Object.keys(result)).toEqual(['findings']);
    expect(emit.mock.calls.some(([type]) => type === 'lint:verification:done')).toBe(false);
  });

  it('语义 schema 失败时写入脱敏诊断，但不把模型原始输出落入事件', async () => {
    const emit = vi.fn();
    const schemaError = Object.assign(
      new Error('No object generated: response did not match schema.'),
      {
        finishReason: 'stop',
        text: 'PRIVATE WIKI CONTENT',
        cause: {
          cause: {
            issues: [{ path: ['findings', 0, 'targetSlug'], message: 'Required' }],
          },
        },
      },
    );
    semanticMock.mockRejectedValue(schemaError);

    await expect(runLintJob(lintJob(), emit)).rejects.toThrow('Semantic lint failed');

    expect(emit).toHaveBeenCalledWith(
      'lint:semantic:error',
      expect.stringContaining('response did not match schema'),
      {
        finishReason: 'stop',
        detail: 'findings.0.targetSlug: Required',
      },
    );
    expect(JSON.stringify(emit.mock.calls)).not.toContain('PRIVATE WIKI CONTENT');
  });
});
