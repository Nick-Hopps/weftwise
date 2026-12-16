import { describe, expect, it } from 'vitest';
import { usageQueryPath } from '../settings-content';

describe('Usage 项目过滤', () => {
  it('项目筛选进入请求 URL，全部项目不附带 subjectId', () => {
    expect(usageQueryPath('30d', 'all')).toBe('/api/usage?window=30d');
    expect(usageQueryPath('7d', 'subject/a'))
      .toBe('/api/usage?window=7d&subjectId=subject%2Fa');
  });
});
