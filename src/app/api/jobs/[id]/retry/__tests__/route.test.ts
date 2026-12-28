import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGet = vi.fn();
const mockRequeue = vi.fn();
const mockEmit = vi.fn();
const mockGetSource = vi.fn();
const mockRetryResearchIngestJob = vi.fn();
const mockGetSubject = vi.fn();
const mockSaveUrlSource = vi.fn();
const mockRequeueWithParams = vi.fn();
const mockGetByIdentity = vi.fn();

vi.mock('@/server/db/repos/checkpoints-repo', () => ({ hasInvalidIngestPlan: () => false, getProgress: () => null }));

vi.mock('@/server/middleware/auth', () => ({
  requireAuth: () => null,
  requireCsrf: () => null,
}));
vi.mock('@/server/jobs/queue', () => ({
  get: (...args: Parameters<typeof mockGet>) => mockGet(...args),
  requeue: (...args: Parameters<typeof mockRequeue>) => mockRequeue(...args),
  requeueJobWithParams: (...args: Parameters<typeof mockRequeueWithParams>) => (
    mockRequeueWithParams(...args)
  ),
}));
vi.mock('@/server/db/repos/subjects-repo', () => ({
  getById: (...args: Parameters<typeof mockGetSubject>) => mockGetSubject(...args),
}));
vi.mock('@/server/sources/source-store', () => ({
  saveUrlSource: (...args: Parameters<typeof mockSaveUrlSource>) => mockSaveUrlSource(...args),
}));
vi.mock('@/server/jobs/events', () => ({
  emit: (...args: Parameters<typeof mockEmit>) => mockEmit(...args),
}));
vi.mock('@/server/db/repos/sources-repo', () => ({
  getSource: (...args: Parameters<typeof mockGetSource>) => mockGetSource(...args),
  getSourceByIdentity: (...args: Parameters<typeof mockGetByIdentity>) => (
    mockGetByIdentity(...args)
  ),
}));
vi.mock('@/server/services/research-approval-service', () => {
  class ResearchApprovalServiceError extends Error {
    constructor(
      readonly code: string,
      message: string,
      readonly httpStatus: number,
      readonly run?: unknown,
    ) {
      super(message);
      this.name = 'ResearchApprovalServiceError';
    }
  }
  return {
    ResearchApprovalServiceError,
    retryResearchIngestJob: (...args: Parameters<typeof mockRetryResearchIngestJob>) => (
      mockRetryResearchIngestJob(...args)
    ),
    retryResearchMultiIngestJob: (...args: unknown[]) => mockRetryResearchMultiIngestJob(...args),
  };
});
const mockRetryResearchMultiIngestJob = vi.hoisted(() => vi.fn());

import { POST } from '../route';

function call() {
  const req = new NextRequest('http://localhost/api/jobs/j1/retry', { method: 'POST' });
  return POST(req, { params: Promise.resolve({ id: 'j1' }) });
}

beforeEach(() => {
  mockGet.mockReset();
  mockRequeue.mockReset().mockReturnValue(true);
  mockEmit.mockReset();
  mockGetSource.mockReset();
  mockRetryResearchIngestJob.mockReset();
  mockGetSubject.mockReset();
  mockSaveUrlSource.mockReset();
  mockRequeueWithParams.mockReset();
  mockGetByIdentity.mockReset();
});

/** 采集失败被回滚过的 URL ingest job：result 带标记，params 带 originUrl。 */
function rolledBackJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'j1',
    type: 'ingest',
    status: 'failed',
    subjectId: 'sub1',
    paramsJson: JSON.stringify({
      sourceId: 'gone-src',
      filename: 'web-example.com-a-1234abcd.html',
      subjectId: 'sub1',
      originUrl: 'https://example.com/a',
    }),
    resultJson: JSON.stringify({ error: { message: 'fetch failed', sourceRolledBack: true } }),
    ...overrides,
  };
}

describe('POST /api/jobs/[id]/retry', () => {
  it('404 当 job 不存在', async () => {
    mockGet.mockReturnValue(null);
    const res = await call();
    expect(res.status).toBe(404);
    expect(mockRequeue).not.toHaveBeenCalled();
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('422 当 job 非 ingest', async () => {
    mockGet.mockReturnValue({ id: 'j1', type: 'lint', status: 'failed' });
    const res = await call();
    expect(res.status).toBe(422);
    expect(mockRequeue).not.toHaveBeenCalled();
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('409 当 job 状态非 failed', async () => {
    mockGet.mockReturnValue({ id: 'j1', type: 'ingest', status: 'running' });
    const res = await call();
    expect(res.status).toBe(409);
    expect(mockRequeue).not.toHaveBeenCalled();
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('409 当 job 已被用户手动终结（result.cancelled=true），不可重试', async () => {
    mockGet.mockReturnValue({
      id: 'j1', type: 'ingest', status: 'failed',
      resultJson: JSON.stringify({ cancelled: true, error: { message: 'x' } }),
    });
    const res = await call();
    expect(res.status).toBe(409);
    expect(mockRequeue).not.toHaveBeenCalled();
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('重排时已被另一窗口取消，返回冲突且不写重试事件', async () => {
    mockGet.mockReturnValue({ id: 'j1', type: 'ingest', status: 'failed' });
    mockRequeue.mockReturnValue(false);
    expect((await call()).status).toBe(409);
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('202 + requeue + emit job:retrying 当 failed ingest', async () => {
    mockGet
      .mockReturnValueOnce({ id: 'j1', type: 'ingest', status: 'failed' })
      .mockReturnValueOnce({ id: 'j1', type: 'ingest', status: 'pending' });
    const res = await call();
    expect(res.status).toBe(202);
    expect(mockRequeue).toHaveBeenCalledWith('j1');
    expect(mockEmit).toHaveBeenCalledWith('j1', 'job:retrying', expect.any(String), expect.objectContaining({ manual: true }));
  });

  it('409 当 job 引用的 source 已被删除（如经 Health 页 Delete source），不 requeue', async () => {
    mockGet.mockReturnValue({
      id: 'j1', type: 'ingest', status: 'failed',
      paramsJson: JSON.stringify({ sourceId: 's1', filename: 'a.md', subjectId: 'sub1' }),
    });
    mockGetSource.mockReturnValue(null);
    const res = await call();
    expect(res.status).toBe(409);
    expect(mockGetSource).toHaveBeenCalledWith('s1');
    expect(mockRequeue).not.toHaveBeenCalled();
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('202 当 job 引用的 source 仍存在', async () => {
    mockGet
      .mockReturnValueOnce({
        id: 'j1', type: 'ingest', status: 'failed',
        paramsJson: JSON.stringify({ sourceId: 's1', filename: 'a.md', subjectId: 'sub1' }),
      })
      .mockReturnValueOnce({ id: 'j1', type: 'ingest', status: 'pending' });
    mockGetSource.mockReturnValue({ id: 's1', subjectId: 'sub1', filename: 'a.md' });
    const res = await call();
    expect(res.status).toBe(202);
    expect(mockRequeue).toHaveBeenCalledWith('j1');
  });

  it('202 当 failed Ingest 携带 Research provenance，原子恢复同一 child job 与 run', async () => {
    mockGet
      .mockReturnValueOnce({
        id: 'j1', type: 'ingest', status: 'failed', subjectId: 'sub1',
        paramsJson: JSON.stringify({
          sourceId: 's1', filename: 'a.md', subjectId: 'sub1',
          researchProvenance: {
            runId: 'run-1', approvalId: 'approval-1', candidateId: 'candidate-1',
          },
        }),
      })
      .mockReturnValueOnce({ id: 'j1', type: 'ingest', status: 'pending', subjectId: 'sub1' });
    mockGetSource.mockReturnValue({ id: 's1', subjectId: 'sub1', filename: 'a.md' });
    mockRetryResearchIngestJob.mockReturnValue({
      run: { id: 'run-1', subjectId: 'sub1', status: 'importing', version: 4 },
    });

    const res = await call();

    expect(res.status).toBe(202);
    expect(mockRetryResearchIngestJob).toHaveBeenCalledWith({
      runId: 'run-1',
      approvalId: 'approval-1',
      candidateId: 'candidate-1',
      ingestJobId: 'j1',
      subjectId: 'sub1',
    });
    expect(mockRequeue).not.toHaveBeenCalled();
    expect(mockEmit).toHaveBeenCalledWith(
      'j1',
      'job:retrying',
      expect.any(String),
      { manual: true, research: true, runId: 'run-1' },
    );
    expect(await res.json()).toMatchObject({
      id: 'j1',
      status: 'pending',
      researchRun: { id: 'run-1', status: 'importing' },
    });
  });

  it('202 当 failed 多源 Research ingest（provenance 带 candidateIds）→ 走多 delivery 恢复原语', async () => {
    mockGet
      .mockReturnValueOnce({
        id: 'j1', type: 'ingest', status: 'failed', subjectId: 'sub1',
        paramsJson: JSON.stringify({
          subjectId: 'sub1',
          sources: [{ sourceId: 's1', filename: 'a.html' }, { sourceId: 's2', filename: 'b.html' }],
          researchProvenance: {
            runId: 'run-1', approvalId: 'approval-1', candidateIds: ['c1', 'c2'], idempotencyKey: 'k',
          },
        }),
      })
      .mockReturnValueOnce({ id: 'j1', type: 'ingest', status: 'pending', subjectId: 'sub1' });
    mockGetSource.mockReturnValue({ id: 's1', subjectId: 'sub1', filename: 'a.html' });
    mockRetryResearchMultiIngestJob.mockReturnValue({
      run: { id: 'run-1', subjectId: 'sub1', status: 'importing', version: 5 },
    });

    const res = await call();

    expect(res.status).toBe(202);
    expect(mockRetryResearchMultiIngestJob).toHaveBeenCalledWith({
      runId: 'run-1', approvalId: 'approval-1', ingestJobId: 'j1', subjectId: 'sub1',
    });
    expect(mockRetryResearchIngestJob).not.toHaveBeenCalled();
    expect(mockRequeue).not.toHaveBeenCalled();
  });

  it('409 当 Research provenance 损坏，不触达状态机', async () => {
    mockGet.mockReturnValue({
      id: 'j1', type: 'ingest', status: 'failed', subjectId: 'sub1',
      paramsJson: JSON.stringify({
        sourceId: 's1', filename: 'a.md', subjectId: 'sub1',
        researchProvenance: { runId: 'run-1', candidateId: 'candidate-1' },
      }),
    });
    mockGetSource.mockReturnValue({ id: 's1', subjectId: 'sub1', filename: 'a.md' });

    const res = await call();

    expect(res.status).toBe(409);
    expect(mockRequeue).not.toHaveBeenCalled();
    expect(mockRetryResearchIngestJob).not.toHaveBeenCalled();
  });
  it('202 当 source 被采集失败回滚过：重建 source 行后带新 sourceId 重排', async () => {
    mockGet.mockReturnValue(rolledBackJob());
    mockGetSource.mockReturnValue(null);
    mockGetSubject.mockReturnValue({ id: 'sub1', slug: 'general' });
    mockSaveUrlSource.mockReturnValue({
      id: 'new-src',
      filename: 'web-example.com-a-1234abcd.html',
      originUrl: 'https://example.com/a',
      contentHash: 'h',
      created: true,
    });
    mockRequeueWithParams.mockReturnValue({ id: 'j1', type: 'ingest', status: 'pending' });

    const res = await call();

    expect(res.status).toBe(202);
    expect(mockSaveUrlSource).toHaveBeenCalledWith(
      { id: 'sub1', slug: 'general' },
      'https://example.com/a',
    );
    expect(mockRequeueWithParams).toHaveBeenCalledWith('j1', {
      sourceId: 'new-src',
      filename: 'web-example.com-a-1234abcd.html',
      sourceAuthGrantId: undefined,
      rolledBackSourceId: undefined,
    });
    expect(mockRequeue).not.toHaveBeenCalled();
    expect(mockEmit).toHaveBeenCalledWith(
      'j1',
      'job:retrying',
      expect.any(String),
      expect.objectContaining({ manual: true, refetched: true }),
    );
  });

  it('409 当没有回滚标记而 source 不存在（用户在 Health 页主动删的源）', async () => {
    mockGet.mockReturnValue(rolledBackJob({
      resultJson: JSON.stringify({ error: { message: 'fetch failed' } }),
    }));
    mockGetSource.mockReturnValue(null);

    const res = await call();

    expect(res.status).toBe(409);
    expect(mockSaveUrlSource).not.toHaveBeenCalled();
    expect(mockRequeueWithParams).not.toHaveBeenCalled();
  });

  it('409 当重建后的原子重排落空（job 已被别处改动）', async () => {
    mockGet.mockReturnValue(rolledBackJob());
    mockGetSource.mockReturnValue(null);
    mockGetSubject.mockReturnValue({ id: 'sub1', slug: 'general' });
    mockSaveUrlSource.mockReturnValue({
      id: 'new-src',
      filename: 'web-example.com-a-1234abcd.html',
      originUrl: 'https://example.com/a',
      contentHash: 'h',
      created: true,
    });
    mockRequeueWithParams.mockReturnValue(null);

    const res = await call();

    expect(res.status).toBe(409);
    expect(mockEmit).not.toHaveBeenCalled();
  });

  it('source 仍在时不重建，走原有 requeue', async () => {
    mockGet
      .mockReturnValueOnce(rolledBackJob())
      .mockReturnValueOnce({ id: 'j1', type: 'ingest', status: 'pending' });
    mockGetSource.mockReturnValue({ id: 'gone-src', subjectId: 'sub1', filename: 'a.html' });

    const res = await call();

    expect(res.status).toBe(202);
    expect(mockSaveUrlSource).not.toHaveBeenCalled();
    expect(mockRequeue).toHaveBeenCalledWith('j1');
  });
  // saveUrlSource 对同 identity 会复用既有行并清空 parsedAt——那条行可能已成功摄入、
  // 挂着页面引用，等于绕开 reingest 的 already-referenced / in-flight 守卫。
  it('409 当同一 URL 的 source 行已经重新存在，不去认领它', async () => {
    mockGet.mockReturnValue(rolledBackJob());
    mockGetSource.mockReturnValue(null);
    mockGetSubject.mockReturnValue({ id: 'sub1', slug: 'general' });
    mockGetByIdentity.mockReturnValue({ id: 'live-src', subjectId: 'sub1' });

    const res = await call();

    expect(res.status).toBe(409);
    expect(mockSaveUrlSource).not.toHaveBeenCalled();
    expect(mockRequeueWithParams).not.toHaveBeenCalled();
  });
});
