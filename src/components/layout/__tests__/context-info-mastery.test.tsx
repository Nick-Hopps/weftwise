// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { ReadingDockProvider, useReadingDock } from '../reading-dock';
import { ContextPanelContextTab } from '../context-panel-context-tab';

vi.mock('next/navigation', () => ({ usePathname: () => '/wiki/target' }));
vi.mock('next/dynamic', () => ({ default: () => () => null }));

const subjects = [{ id: 'one', name: 'Machine learning', slug: 'ml' }];
const page = {
  subjectId: 'one',
  slug: 'target',
  title: 'Target',
  content: '读一本书。Read one book.',
  frontmatter: {
    title: 'Target',
    created: '2026-12-01',
    updated: '2026-12-20',
    tags: [] as string[],
    sources: ['lesson.md', 'legacy.pdf'],
  },
  backlinks: [],
};
const dayAt = (offsetDays: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays, 9).toISOString();
};
const verdict = {
  state: 'mastered',
  confidence: 'high',
  evidenceCount: 5,
  lastEvidenceAt: dayAt(-1),
  dueAt: dayAt(0),
  expiresAt: dayAt(30),
  recent: [
    { kind: 'quiz-correct', polarity: 'positive', strength: 'strong', anchor: '第一段', createdAt: dayAt(-1) },
    { kind: 'page-read', polarity: 'exposure', strength: 'weak', anchor: null, createdAt: dayAt(-2) },
  ],
};

let client: QueryClient;
const request = vi.fn();
const openSource = vi.fn();
const onNavigate = vi.fn();

function OpenSourceProbe() {
  const dock = useReadingDock();
  const set = dock?.setOpenSource;
  useEffect(() => {
    if (!set) return;
    set(() => openSource);
    return () => set(null);
  }, [set]);
  return null;
}

beforeEach(() => {
  useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(['subjects'], subjects);
  client.setQueryData(['page-detail', 'one', 'target'], page);
  request.mockReset();
  openSource.mockReset();
  onNavigate.mockReset();
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUIStore.setState(useUIStore.getInitialState());
});

function mount() {
  render(
    <QueryClientProvider client={client}>
      <ReadingDockProvider>
        <ContextPanelContextTab slug="target" view="info" onNavigate={onNavigate} />
        <OpenSourceProbe />
      </ReadingDockProvider>
    </QueryClientProvider>,
  );
}

it('信息页复用掌握度缓存并展示状态、置信度、证据条数、到期与可展开最近证据', () => {
  client.setQueryData(['mastery', 'one', 'target'], verdict);
  request.mockResolvedValue(Response.json({ sources: [] }));
  mount();
  expect(screen.getByText('Mastery')).toBeTruthy();
  expect(screen.getByText('Mastered')).toBeTruthy();
  expect(screen.getByText('high confidence')).toBeTruthy();
  expect(screen.getByText('Evidence: 5')).toBeTruthy();
  expect(screen.getByText('Due today')).toBeTruthy();
  expect(screen.queryByText('Self-test passed')).toBeNull();
  const toggle = screen.getByRole('button', { name: 'Recent evidence (2)' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText(/Self-test passed/)).toBeTruthy();
  expect(screen.getByText('Read to the end')).toBeTruthy();
  // 内部证据锚点（题目哈希）不对用户展示。
  expect(screen.queryByText(/第一段/)).toBeNull();
  fireEvent.click(toggle);
  expect(screen.queryByText(/Self-test passed/)).toBeNull();
  const masteryCalls = request.mock.calls.filter(([url]) => String(url).startsWith('/api/mastery'));
  expect(masteryCalls).toEqual([]);
});

it('逾期时显示逾期天数，未掌握且无到期时间时不显示到期行', async () => {
  client.setQueryData(['mastery', 'one', 'target'], {
    ...verdict,
    dueAt: dayAt(-2),
  });
  request.mockResolvedValue(Response.json({ sources: [] }));
  mount();
  expect(screen.getByText('Overdue 2 days')).toBeTruthy();
  cleanup();
  client.setQueryData(['mastery', 'one', 'target'], {
    state: 'exposed',
    confidence: 'low',
    evidenceCount: 1,
    lastEvidenceAt: dayAt(-1),
    dueAt: null,
    expiresAt: null,
    recent: [],
  });
  mount();
  expect(screen.getByText('Exposed')).toBeTruthy();
  expect(screen.getByText('low confidence')).toBeTruthy();
  expect(screen.getByText('Evidence: 1')).toBeTruthy();
  expect(screen.queryByText(/Due today|Overdue|Review on/)).toBeNull();
});

it('meta 页不显示也不请求掌握度', () => {
  client.setQueryData(['page-detail', 'one', 'target'], {
    ...page,
    frontmatter: { ...page.frontmatter, tags: ['meta'], sources: [] },
  });
  mount();
  expect(screen.queryByText('Mastery')).toBeNull();
  expect(request.mock.calls.some(([url]) => String(url).startsWith('/api/mastery'))).toBe(false);
});

it('掌握度加载失败可局部重试，不影响其他元信息', async () => {
  let attempts = 0;
  request.mockImplementation(async (url: string) => {
    if (String(url).startsWith('/api/mastery')) {
      attempts += 1;
      if (attempts === 1) return new Response('', { status: 503 });
      return Response.json({
        mastery: {
          state: 'unknown',
          confidence: 'none',
          evidenceCount: 0,
          lastEvidenceAt: null,
          dueAt: null,
          expiresAt: null,
          recent: [],
        },
      });
    }
    return Response.json({ sources: [] });
  });
  mount();
  expect(screen.getByText('Words').nextElementSibling?.textContent).toBe('7');
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText('Could not load mastery')).toBeTruthy();
  fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Not studied')).toBeTruthy();
  expect(screen.getByText('Evidence: 0')).toBeTruthy();
  expect(attempts).toBe(2);
});

it('命中真实来源的条目可打开对照并跳来源详情，未命中的旧文本保持只读', async () => {
  client.setQueryData(['mastery', 'one', 'target'], verdict);
  request.mockResolvedValue(
    Response.json({
      sources: [
        { id: 'src-1', name: 'lesson.md', format: 'text', added: '2026-12-01', title: 'Lesson source', text: 'Body' },
      ],
    }),
  );
  mount();
  const row = await screen.findByRole('button', { name: /lesson\.md/ });
  fireEvent.click(row);
  expect(openSource).toHaveBeenCalledWith('src-1');
  expect(onNavigate).toHaveBeenCalled();
  const link = screen.getByRole('link', { name: 'Open source page' });
  expect(link.getAttribute('href')).toBe('/sources/src-1?s=ml');
  expect(screen.getByText('legacy.pdf')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /legacy\.pdf/ })).toBeNull();
  expect(screen.queryByRole('link', { name: /legacy\.pdf/ })).toBeNull();
});

it('来源列表请求失败时退回只读文本，不造假链接', async () => {
  client.setQueryData(['mastery', 'one', 'target'], verdict);
  request.mockResolvedValue(new Response('', { status: 503 }));
  mount();
  expect(screen.getByText('lesson.md')).toBeTruthy();
  await waitFor(() =>
    expect(request.mock.calls.some(([url]) => String(url).startsWith('/api/sources?'))).toBe(true),
  );
  expect(screen.queryByRole('button', { name: /lesson\.md/ })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Open source page' })).toBeNull();
  expect(screen.getByText('legacy.pdf')).toBeTruthy();
});
