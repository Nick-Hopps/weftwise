import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { Job } from '@/lib/contracts';

const mockGenerateBriefs = vi.fn();
const mockResolveSubject = vi.fn();
const mockResolveTopics = vi.fn();
const mockListLatestCompletedLint = vi.fn();
const mockEnqueue = vi.fn();
const MockResearchBriefError = vi.hoisted(() => class ResearchBriefError extends Error {});
const MockResearchScopeError = vi.hoisted(() => class ResearchScopeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
});

vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (...args: unknown[]) => mockResolveSubject(...args),
}));
vi.mock('@/server/jobs/queue', () => ({
  enqueue: (...args: unknown[]) => mockEnqueue(...args),
  listLatestCompletedLint: (...args: unknown[]) => mockListLatestCompletedLint(...args),
}));
vi.mock('@/server/services/research-brief-service', () => ({
  MAX_BRIEF_TOPIC_LENGTH: 500,
  ResearchBriefError: MockResearchBriefError,
  generateResearchBriefs: (...args: unknown[]) => mockGenerateBriefs(...args),
}));
vi.mock('@/server/services/research-scope', () => ({
  ResearchScopeError: MockResearchScopeError,
  resolveTopicsFromFindingIds: (...args: unknown[]) => mockResolveTopics(...args),
}));

import { POST } from '../route';

const FINDING_ID = 'a'.repeat(64);

function req(body: unknown) {
  return new NextRequest('http://localhost/api/research/brief', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function lintJob(): Job {
  return {
    id: 'lint-1',
    type: 'lint',
    status: 'completed',
    subjectId: 's1',
    paramsJson: JSON.stringify({ subjectId: 's1' }),
    resultJson: JSON.stringify({ findings: [] }),
    createdAt: '2026-09-07T10:00:00.000Z',
    startedAt: '2026-09-07T10:00:00.000Z',
    completedAt: '2026-09-07T10:00:30.000Z',
    leaseExpiresAt: null,
    heartbeatAt: null,
    attemptCount: 0,
  };
}

beforeEach(() => {
  mockGenerateBriefs.mockReset();
  mockResolveSubject.mockReset();
  mockResolveTopics.mockReset();
  mockListLatestCompletedLint.mockReset();
  mockEnqueue.mockReset();
  mockResolveSubject.mockReturnValue({
    subject: { id: 's1', slug: 'general', name: 'General', description: '' },
    error: null,
  });
  mockGenerateBriefs.mockResolvedValue(['brief']);
  mockResolveTopics.mockReturnValue(['gRPC streaming']);
  mockListLatestCompletedLint.mockReturnValue(lintJob());
});

describe('POST /api/research/brief', () => {
  it('topics 分支：trim 后同步生成并原样返回', async () => {
    mockGenerateBriefs.mockResolvedValueOnce(['b1', 'b2']);
    const res = await POST(req({ topics: ['  Rust async ', 'Tokio'] }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ briefs: ['b1', 'b2'] });
    expect(mockGenerateBriefs).toHaveBeenCalledWith(expect.objectContaining({
      topics: ['Rust async', 'Tokio'],
    }));
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('空数组、超过 10 条、单条超长、既无 topics 也无 findingIds → 400', async () => {
    expect((await POST(req({ topics: [] }))).status).toBe(400);
    expect((await POST(req({ topics: Array.from({ length: 11 }, (_, i) => `t${i}`) }))).status).toBe(400);
    expect((await POST(req({ topics: ['x'.repeat(501)] }))).status).toBe(400);
    expect((await POST(req({}))).status).toBe(400);
    expect(mockGenerateBriefs).not.toHaveBeenCalled();
  });

  it('findingIds 分支：解析主题后生成；lint 快照过期 → 409', async () => {
    const ok = await POST(req({ findingIds: [FINDING_ID], lintJobId: 'lint-1' }));
    expect(ok.status).toBe(200);
    expect(mockResolveTopics).toHaveBeenCalledWith('s1', 'lint-1', [FINDING_ID]);
    expect(mockGenerateBriefs).toHaveBeenCalledWith(expect.objectContaining({
      topics: ['gRPC streaming'],
    }));

    const stale = await POST(req({ findingIds: [FINDING_ID], lintJobId: 'lint-0' }));
    expect(stale.status).toBe(409);
  });

  it('findingIds 分支：scope 解析失败 → 400', async () => {
    mockResolveTopics.mockImplementationOnce(() => {
      throw new MockResearchScopeError('unknown-finding', 'no such finding');
    });
    const res = await POST(req({ findingIds: [FINDING_ID], lintJobId: 'lint-1' }));
    expect(res.status).toBe(400);
  });

  it('LLM 失败 → 502，且不入队任何 job', async () => {
    mockGenerateBriefs.mockRejectedValueOnce(new MockResearchBriefError('llm down'));
    const res = await POST(req({ topics: ['a'] }));
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ error: 'brief-generation-failed' });
    expect(mockEnqueue).not.toHaveBeenCalled();
  });
});
