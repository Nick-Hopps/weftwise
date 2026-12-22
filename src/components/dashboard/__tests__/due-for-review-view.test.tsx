// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/components/i18n-provider';
import type { MasteryDueResult } from '@/lib/contracts';
import { useUIStore } from '@/stores/ui-store';
import { DueForReview } from '../due-for-review';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/' }));

const DAY_MS = 86_400_000;
const entry = (index: number) => ({
  slug: 'page-' + index,
  title: 'Topic ' + index,
  dueAt: new Date(Date.now() - index * DAY_MS).toISOString(),
  expiresAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
  confidence: 'high' as const,
});

let payload: MasteryDueResult;

beforeEach(() => {
  useUIStore.setState({
    ...useUIStore.getInitialState(),
    currentSubjectId: 's1',
    currentSubjectSlug: 'math',
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (String(url).startsWith('/api/mastery')) return Response.json(payload);
      throw Error('unexpected ' + url);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <DueForReview subjectSlug="math" />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('DueForReview 卡片化与展开', () => {
  it('卡片容器与标题规格统一，默认展示 3 条并支持展开全部', async () => {
    payload = { entries: [1, 2, 3, 4, 5].map(entry), total: 23, limit: 20 };
    mount();
    const section = await screen.findByRole('region', { name: /Due for Review/ });
    expect(section.querySelector('ul')?.className).toContain('rounded-xl border border-border bg-surface divide-y divide-border-subtle');
    const heading = screen.getByRole('heading', { name: /Due for Review/ });
    expect(heading.className).toContain('text-base');
    expect(heading.className).toContain('font-semibold');
    expect(screen.getByText('23')).toBeTruthy();
    expect(screen.getByText(/spacing schedule/)).toBeTruthy();
    expect(screen.getByText('Topic 1')).toBeTruthy();
    expect(screen.getByText('Topic 3')).toBeTruthy();
    expect(screen.queryByText('Topic 4')).toBeNull();
    expect(screen.queryByText(/18 more/)).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Show all (5)' });
    fireEvent.click(toggle);
    expect(screen.getByText('Topic 5')).toBeTruthy();
    expect(screen.getByText('18 more not listed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.queryByText('Topic 4')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show all (5)' })).toBeTruthy();
  });

  it('不超过 3 条时不显示展开控件', async () => {
    payload = { entries: [1, 2, 3].map(entry), total: 3, limit: 20 };
    mount();
    await screen.findByRole('region', { name: /Due for Review/ });
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Topic 3')).toBeTruthy();
    expect(screen.queryByText(/more not listed/)).toBeNull();
  });

  it('条目数超过接口上限时在展开态底部说明真实余量', async () => {
    payload = { entries: [1, 2].map(entry), total: 9, limit: 20 };
    mount();
    await screen.findByRole('region', { name: /Due for Review/ });
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('7 more not listed')).toBeTruthy();
  });
});
