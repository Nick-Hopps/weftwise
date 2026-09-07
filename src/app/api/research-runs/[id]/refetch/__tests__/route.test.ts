import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  resolveSubject: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (...args: unknown[]) => mocks.resolveSubject(...args),
}));
vi.mock('@/server/services/research-approval-service', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/services/research-approval-service')>();
  return {
    ...original,
    refetchResearchCandidates: (...args: unknown[]) => mocks.refetch(...args),
  };
});

import { POST } from '../route';
import { ResearchApprovalServiceError } from '@/server/services/research-approval-service';

const CANDIDATE = 'c'.repeat(64);

function req(body: unknown) {
  return new NextRequest('http://localhost/api/research-runs/run-1/refetch', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
const params = { params: Promise.resolve({ id: 'run-1' }) };

beforeEach(() => {
  mocks.resolveSubject.mockReset().mockReturnValue({ subject: { id: 's1', slug: 'general' }, error: null });
  mocks.refetch.mockReset().mockReturnValue({ run: { id: 'run-1', status: 'importing' }, coordinatorJobId: 'coord-2' });
});

describe('POST /api/research-runs/:id/refetch', () => {
  it('合法请求 → 202，透传 candidateIds / expectedVersion / 凭据', async () => {
    const res = await POST(req({
      subjectId: 's1',
      candidateIds: [CANDIDATE],
      expectedVersion: 3,
      credentials: { cookie: 'session=abc' },
    }), params);
    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toMatchObject({ coordinatorJobId: 'coord-2' });
    expect(mocks.refetch).toHaveBeenCalledWith(expect.objectContaining({
      runId: 'run-1',
      subjectId: 's1',
      candidateIds: [CANDIDATE],
      expectedVersion: 3,
      credentials: { cookie: 'session=abc' },
    }));
  });

  it('空 candidateIds、非 hex、重复、非法 expectedVersion → 400', async () => {
    for (const body of [
      { subjectId: 's1', candidateIds: [], expectedVersion: 1 },
      { subjectId: 's1', candidateIds: ['nope'], expectedVersion: 1 },
      { subjectId: 's1', candidateIds: [CANDIDATE, CANDIDATE], expectedVersion: 1 },
      { subjectId: 's1', candidateIds: [CANDIDATE], expectedVersion: 0 },
      { subjectId: 's1', candidateIds: [CANDIDATE], expectedVersion: 1, credentials: {} },
    ]) {
      expect((await POST(req(body), params)).status).toBe(400);
    }
    expect(mocks.refetch).not.toHaveBeenCalled();
  });

  it('服务层业务错误按其 httpStatus 与 code 回传', async () => {
    mocks.refetch.mockImplementationOnce(() => {
      throw new ResearchApprovalServiceError('RESEARCH_RUN_NOT_RETRYABLE', 'nope', 409);
    });
    const res = await POST(req({ subjectId: 's1', candidateIds: [CANDIDATE], expectedVersion: 1 }), params);
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: 'RESEARCH_RUN_NOT_RETRYABLE' });
  });
});
