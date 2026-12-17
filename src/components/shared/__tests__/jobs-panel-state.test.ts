import { describe, expect, it, vi } from 'vitest';
import type { TaskSummary } from '@/lib/contracts';
import { requestTrackedJobCancel, shouldRefreshPageForCompletedJob, taskMenuRows } from '../jobs-panel-state';

describe('requestTrackedJobCancel', () => {
  it('调用通用取消 API 终结失败授权任务', async () => {
    const apiFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));

    await requestTrackedJobCancel('job/1', apiFetch);

    expect(apiFetch).toHaveBeenCalledWith('/api/jobs/job%2F1/cancel', { method: 'POST' });
  });

  it('取消失败时抛错并保留调用方的任务行', async () => {
    const apiFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Cannot cancel this job' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(requestTrackedJobCancel('job-1', apiFetch)).rejects.toThrow('Cannot cancel this job');
  });
});

describe('image-insert presentation', () => {
  it('只在插图任务成功完成时刷新页面', () => {
    expect(shouldRefreshPageForCompletedJob('image-insert', 'completed')).toBe(true);
    expect(shouldRefreshPageForCompletedJob('image-insert', 'failed')).toBe(false);
    expect(shouldRefreshPageForCompletedJob('research', 'completed')).toBe(false);
  });
});

describe('taskMenuRows', () => {
  const task = (id: string, status: TaskSummary['status'], requiresAuth = false): TaskSummary => ({
    id,
    status,
    requiresAuth,
    type: 'ingest',
    label: id,
    subjectName: null,
    subjectId: null,
    subjectSlug: null,
    createdAt: '2026-12-16',
    startedAt: null,
    completedAt: null,
    attemptCount: 1,
  });
  it('重要提醒、待登录、当前工作和历史去重，覆盖旧记录时以新状态为准', () => {
    const auth = task('sign', 'failed', true);
    const active = task('next', 'running');
    const rows = taskMenuRows(
      {
        active: [active, task('wait', 'pending')],
        attention: [auth],
        recent: [auth, task('done', 'completed'), task('end', 'cancelled')],
      },
      task('next', 'failed'),
    );
    expect(rows.map((r) => r.id)).toEqual(['sign', 'next', 'wait', 'done', 'end']);
    expect(rows[1]).toBe(active);
  });
  it('最新提醒在有排队任务时仍能直接找到，展示不超过五条', () => {
    const rows = taskMenuRows(
      { active: Array.from({ length: 12 }, (_, i) => task(String(i), 'pending')), attention: [], recent: [] },
      task('failed', 'failed'),
    );
    expect(rows.map((r) => r.id)).toEqual(['failed', '0', '1', '2', '3']);
    expect(taskMenuRows(undefined, null)).toEqual([]);
  });
});

it('只在没有旧列表响应在途时回收已离开摘要、补查与待确认记录的通知标识', async () => {
  const { pruneTaskNotifications } = await import('../jobs-panel-state');
  const sent = new Map(
    Array.from({ length: 1000 }, (_, i) => [String(i), { attempt: 1, status: 'completed' as const }]),
  );
  const active = new Set(['22', '23']);
  const terminal = [{ id: '24' }, { id: '25' }];
  const observed = new Map([['26', true]]);
  pruneTaskNotifications(sent, active, terminal, observed, true);
  expect(sent.size).toBe(1000);
  pruneTaskNotifications(sent, active, terminal, observed, false);
  expect([...sent.keys()]).toEqual(['22', '23', '24', '25', '26']);
  pruneTaskNotifications(sent, new Set(), [], new Map(), false);
  expect(sent.size).toBe(0);
});
