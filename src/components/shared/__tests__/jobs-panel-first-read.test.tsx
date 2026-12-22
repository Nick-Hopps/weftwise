// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TaskOverview, TaskSummary } from '@/lib/contracts';
import { useUIStore } from '@/stores/ui-store';
import { rememberFirstRead } from '@/lib/ingest-studio';
import { GlobalJobTracker } from '../global-job-tracker';
import { JobsPanel } from '../jobs-panel';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => '/' }));

const request = vi.fn<typeof fetch>();
let overview: TaskOverview;
let client: QueryClient;

const completed = (id: string): TaskSummary => ({
  id,
  type: 'ingest',
  status: 'completed',
  attemptCount: 1,
  createdAt: '2026-12-17T00:00:00.000Z',
  startedAt: '2026-12-17T00:00:00.000Z',
  completedAt: '2026-12-17T00:01:00.000Z',
  label: id + '.md',
  subjectId: 'a',
  subjectName: 'AI',
  subjectSlug: 'ml',
  requiresAuth: false,
});

beforeEach(() => {
  sessionStorage.clear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useUIStore.setState({ ...useUIStore.getInitialState(), currentSubjectId: 'a' });
  overview = { active: [], recent: [completed('done'), completed('plain')], attention: [] };
  rememberFirstRead('a', 'done', 'first');
  request.mockReset().mockImplementation(async (path) => {
    const url = String(path);
    if (url === '/api/jobs?view=overview') return Response.json(overview);
    if (url === '/api/jobs/done/preview?subjectId=a&directory=1') {
      return Response.json({ pages: [{ slug: 'first' }] });
    }
    if (url.startsWith('/api/jobs?view=tracked')) return Response.json([]);
    throw Error('unexpected ' + url);
  });
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

it('弹层完成行用兄弟结构直达首读，只对有首读记录的任务校验目录', async () => {
  render(
    <QueryClientProvider client={client}>
      <GlobalJobTracker>
        <JobsPanel />
      </GlobalJobTracker>
    </QueryClientProvider>,
  );
  const trigger = await screen.findByRole('button', { name: 'Task center' });
  await waitFor(() => expect(trigger.hasAttribute('data-attention')).toBe(false));
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Task center' });
  const start = await within(dialog).findByRole('link', { name: 'Start reading' });
  expect(start.getAttribute('href')).toBe('/wiki/first?s=ml');
  expect(within(dialog).getByRole('link', { name: /done\.md/ }).getAttribute('href')).toBe('/ingest?task=done');
  expect(within(dialog).getByRole('link', { name: /plain\.md/ }).getAttribute('href')).toBe('/ingest?task=plain');
  expect(dialog.querySelectorAll('a a')).toHaveLength(0);
  const previewCalls = request.mock.calls.map(([path]) => String(path)).filter((url) => url.includes('/preview'));
  expect(previewCalls).toEqual(['/api/jobs/done/preview?subjectId=a&directory=1']);
});
