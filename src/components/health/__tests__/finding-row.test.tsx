// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnrichedLintFinding } from '@/lib/contracts';

vi.mock('@/components/i18n-provider', async () => {
  const { createI18n } = await import('@/lib/i18n/translator');
  return {
    useI18n: () => ({ ...createI18n('en'), setLocale: vi.fn(), isLocalePending: false }),
  };
});

import { FindingRow } from '../finding-row';

const LONG_DESCRIPTION = '这条描述很长，折叠时只显示两行。'.repeat(30);

const finding: EnrichedLintFinding = {
  id: 'contradiction-1',
  subjectId: 'subject-1',
  subjectSlug: 'general',
  type: 'contradiction',
  severity: 'warning',
  pageSlug: 'page-a',
  description: LONG_DESCRIPTION,
  suggestedFix: '以较新的来源为准。',
};

describe('FindingRow 问题描述', () => {
  afterEach(cleanup);

  it('折叠时限制两行；展开详情后取消截断，再收起恢复', () => {
    render(<FindingRow finding={finding} />);
    const description = screen.getByText(LONG_DESCRIPTION);
    expect(description.className).toContain('line-clamp-2');

    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(description.className).not.toContain('line-clamp');
    // 无空格的长串（URL、slug）也不能把行撑破
    expect(description.className).toContain('break-words');

    fireEvent.click(screen.getByRole('button', { name: 'Hide details' }));
    expect(description.className).toContain('line-clamp-2');
  });

  it('没有建议也没有处置方案的条目同样能展开看全描述（不渲染空的详情面板）', () => {
    render(<FindingRow finding={{ ...finding, suggestedFix: null }} />);
    const description = screen.getByText(LONG_DESCRIPTION);
    expect(description.className).toContain('line-clamp-2');
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(description.className).not.toContain('line-clamp');
    expect(screen.queryByText('Recommended change')).toBeNull();
    expect(screen.queryByText('Why this action')).toBeNull();
  });
});
