import { describe, expect, it } from 'vitest';
import { resolvePageSubjectFallback } from '@/server/wiki/page-subject-fallback';

describe('resolvePageSubjectFallback', () => {
  it('?s= 未显式生效且恰有一个其他 subject 拥有该 slug：回退到它', () => {
    expect(
      resolvePageSubjectFallback({
        explicitSubject: false,
        candidateSubjectIds: ['id-b'],
      }),
    ).toBe('id-b');
  });

  it('多个 subject 同名（index / log 元页面）：不猜，返回 null', () => {
    expect(
      resolvePageSubjectFallback({
        explicitSubject: false,
        candidateSubjectIds: ['id-b', 'id-c'],
      }),
    ).toBeNull();
  });

  it('没有其他 subject 拥有该 slug：null（走 404）', () => {
    expect(
      resolvePageSubjectFallback({ explicitSubject: false, candidateSubjectIds: [] }),
    ).toBeNull();
  });

  it('?s= 显式指定了 subject：即便唯一命中也不越权，返回 null（维持提示页）', () => {
    expect(
      resolvePageSubjectFallback({
        explicitSubject: true,
        candidateSubjectIds: ['id-b'],
      }),
    ).toBeNull();
  });
});
