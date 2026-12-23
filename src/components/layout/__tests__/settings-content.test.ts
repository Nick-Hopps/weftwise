import { describe, expect, it } from 'vitest';
import { usageQueryPath } from '../settings-usage';

describe('Usage 项目过滤', () => {
  it('项目筛选进入请求 URL，全部项目不附带 subjectId', () => {
    expect(usageQueryPath('today', 'all')).toBe('/api/usage?window=today');
    expect(usageQueryPath('30d', 'all')).toBe('/api/usage?window=30d');
    expect(usageQueryPath('7d', 'subject/a'))
      .toBe('/api/usage?window=7d&subjectId=subject%2Fa');
  });
});
