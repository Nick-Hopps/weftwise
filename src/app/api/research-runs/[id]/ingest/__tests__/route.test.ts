import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  resolveSubject: vi.fn(),
  start: vi.fn(),
}));

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (...args: unknown[]) => mocks.resolveSubject(...args),
}));
vi.mock('@/server/services/research-approval-service', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/services/research-approval-service')>();
  return {
    ...original,
    startResearchIngest: (...args: unknown[]) => mocks.start(...args),
  };
});

import { POST } from '../route';
import { ResearchApprovalServiceError } from '@/server/services/research-approval-service';

const CANDIDATE = 'd'.repeat(64);

function req(body: unknown) {
  return new NextRequest('http://localhost/api/research-runs/run-1/ingest', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
const params = { params: Promise.resolve({ id: 'run-1' }) };

beforeEach(() => {
  mocks.resolveSubject.mockReset().mockReturnValue({ subject: { id: 's1', slug: 'general' }, error: null });
  mocks.start.mockReset().mockReturnValue({ run: { id: 'run-1', status: 'importing' }, ingestJobId: 'ingest-9', replayed: false });
});

describe('POST /api/research-runs/:id/ingest', () => {
  it('合法请求 → 202 并返回 ingestJobId', async () => {
    const res = await POST(req({
      subjectId: 's1',
      candidateIds: [CANDIDATE],
      expectedVersion: 2,
      idempotencyKey: 'ingest-key',
    }), params);
    expect(res.status).toBe(202);
    await expect(res.json()).resolves.toMatchObject({ ingestJobId: 'ingest-9' });
    expect(mocks.start).toHaveBeenCalledWith({
      runId: 'run-1',
      subjectId: 's1',
      candidateIds: [CANDIDATE],
      expectedVersion: 2,
      idempotencyKey: 'ingest-key',
    });
  });

  it('空/非 hex/重复 candidateIds、缺 idempotencyKey、非法 expectedVersion → 400', async () => {
    for (const body of [
      { subjectId: 's1', candidateIds: [], expectedVersion: 1, idempotencyKey: 'k' },
      { subjectId: 's1', candidateIds: ['x'], expectedVersion: 1, idempotencyKey: 'k' },
      { subjectId: 's1', candidateIds: [CANDIDATE, CANDIDATE], expectedVersion: 1, idempotencyKey: 'k' },
      { subjectId: 's1', candidateIds: [CANDIDATE], expectedVersion: 1 },
      { subjectId: 's1', candidateIds: [CANDIDATE], expectedVersion: -1, idempotencyKey: 'k' },
    ]) {
      expect((await POST(req(body), params)).status).toBe(400);
    }
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('服务层业务错误按 httpStatus/code 回传', async () => {
    mocks.start.mockImplementationOnce(() => {
      throw new ResearchApprovalServiceError('RESEARCH_RUN_STALE', 'stale', 409);
    });
    const res = await POST(req({ subjectId: 's1', candidateIds: [CANDIDATE], expectedVersion: 1, idempotencyKey: 'k' }), params);
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: 'RESEARCH_RUN_STALE' });
  });
});
