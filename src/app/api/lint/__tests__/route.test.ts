import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const queueMock = vi.hoisted(() => ({ enqueue: vi.fn() }));
const authMock = vi.hoisted(() => vi.fn());
const csrfMock = vi.hoisted(() => vi.fn());
const subjectMock = vi.hoisted(() => vi.fn());

vi.mock('@/server/jobs/queue', () => queueMock);
vi.mock('@/server/middleware/auth', () => ({
  requireAuth: (...args: unknown[]) => authMock(...args),
  requireCsrf: (...args: unknown[]) => csrfMock(...args),
}));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: (...args: unknown[]) => subjectMock(...args),
}));

import { POST } from '../route';

const SUBJECT = {
  id: 'subject-1',
  slug: 'general',
  name: 'General',
  description: '',
  augmentationLevel: 'standard',
  createdAt: '2026-07-15T00:00:00.000Z',
  updatedAt: '2026-07-15T00:00:00.000Z',
};

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/lint', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  authMock.mockReturnValue(null);
  csrfMock.mockReturnValue(null);
  subjectMock.mockReturnValue({ subject: SUBJECT, error: null });
  queueMock.enqueue.mockReturnValue({ id: 'lint-next' });
});

describe('POST /api/lint', () => {
  it('subject-scoped 请求入队该 subject 的发现式 lint', async () => {
    const response = await POST(request({ subjectId: SUBJECT.id }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      jobId: 'lint-next',
      subjectId: SUBJECT.id,
      subjectSlug: SUBJECT.slug,
    });
    expect(queueMock.enqueue).toHaveBeenCalledWith(
      'lint',
      { subjectId: SUBJECT.id },
      SUBJECT.id,
    );
  });

  it('allSubjects 请求入队无 subject 的全量 lint', async () => {
    const response = await POST(request({ allSubjects: true }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      jobId: 'lint-next',
      scope: 'all-subjects',
    });
    expect(queueMock.enqueue).toHaveBeenCalledWith('lint', {}, null);
    expect(subjectMock).not.toHaveBeenCalled();
  });

  // verification 模式（修后复扫）已退役，修后判定由 postcondition 投影负责。
  // 残留的 verification 字段按未知字段忽略，不特判、不进 job params。
  it('忽略已退役的 verification 字段，按普通发现式 lint 入队', async () => {
    const response = await POST(request({
      subjectId: SUBJECT.id,
      verification: { baselineLintJobId: 'lint-origin', remediationJobId: 'fix-1' },
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      jobId: 'lint-next',
      subjectId: SUBJECT.id,
      subjectSlug: SUBJECT.slug,
    });
    expect(queueMock.enqueue).toHaveBeenCalledWith(
      'lint',
      { subjectId: SUBJECT.id },
      SUBJECT.id,
    );
  });
});
