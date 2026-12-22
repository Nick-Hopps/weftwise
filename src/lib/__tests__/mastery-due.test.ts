import { describe, expect, it } from 'vitest';
import { describeMasteryDue } from '@/lib/mastery-due';

describe('describeMasteryDue', () => {
  const now = new Date(2026, 11, 22, 12, 0, 0);

  it('无效或空值返回 null', () => {
    expect(describeMasteryDue(null, now)).toBeNull();
    expect(describeMasteryDue('not-a-date', now)).toBeNull();
  });

  it('同一本地日历日算今天到期', () => {
    expect(describeMasteryDue(new Date(2026, 11, 22, 0, 5).toISOString(), now)).toEqual({ kind: 'today' });
    expect(describeMasteryDue(new Date(2026, 11, 22, 23, 55).toISOString(), now)).toEqual({ kind: 'today' });
  });

  it('早于今天按整日差计算逾期天数', () => {
    expect(describeMasteryDue(new Date(2026, 11, 21, 23, 0).toISOString(), now)).toEqual({
      kind: 'overdue',
      days: 1,
    });
    expect(describeMasteryDue(new Date(2026, 11, 19, 9, 0).toISOString(), now)).toEqual({
      kind: 'overdue',
      days: 3,
    });
  });

  it('晚于今天返回本地日历日期', () => {
    expect(describeMasteryDue(new Date(2026, 11, 27, 8, 30).toISOString(), now)).toEqual({
      kind: 'future',
      date: '2026-12-27',
    });
  });
});
