import { describe, expect, it, vi } from 'vitest';

const queueMocks = vi.hoisted(() => ({ getOrCreateJobAtomic: vi.fn() }));
vi.mock('@/server/jobs/queue', () => queueMocks);

import { planCreatesPages, tryEnqueueReadingPath } from '../reading-path-enqueue';

describe('tryEnqueueReadingPath', () => {
  it('入队失败只记日志，不向已提交的写入抛错', () => {
    queueMocks.getOrCreateJobAtomic.mockImplementation(() => { throw new Error('db locked'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => tryEnqueueReadingPath('s1')).not.toThrow();
    warn.mockRestore();
  });
});

describe('planCreatesPages', () => {
  it('含 create 的计划判为新建页；缺字段视为否', () => {
    expect(planCreatesPages({ affectedPages: [{ action: 'update' }, { action: 'create' }] })).toBe(true);
    expect(planCreatesPages({ affectedPages: [{ action: 'delete' }] })).toBe(false);
    expect(planCreatesPages({})).toBe(false);
  });
});
