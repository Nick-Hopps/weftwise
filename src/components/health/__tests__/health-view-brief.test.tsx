// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// 必须先于 store 模块求值：Node ≥22 的实验性 localStorage 会挡住 jsdom 的实现。
import '@/test/local-storage-shim';
import { useUIStore } from '@/stores/ui-store';
import type { EnrichedLintFinding, HealthSnapshot } from '@/lib/contracts';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/health',
}));

import { HealthView } from '../health-view';

const SUBJECT_ID = 'subject-1';

const gap: EnrichedLintFinding = {
  id: 'gap-1',
  subjectId: SUBJECT_ID,
  subjectSlug: 'general',
  type: 'coverage-gap',
  severity: 'warning',
  pageSlug: 'page-gap',
  description: 'Rust async runtimes 尚无页面',
  suggestedFix: null,
};

/** 另一条 finding，用来覆盖「提交窗口内的运行态呈现」——plan 刻意不是 queued。 */
const broken: EnrichedLintFinding = {
  id: 'broken-1',
  subjectId: SUBJECT_ID,
  subjectSlug: 'general',
  type: 'broken-link',
  severity: 'warning',
  pageSlug: 'page-broken',
  description: '指向不存在的页面',
  suggestedFix: null,
};

const snapshot: HealthSnapshot = {
  jobId: 'lint-1',
  ranAt: '2026-09-11T00:00:00.000Z',
  bySeverity: { critical: 0, warning: 2, info: 0 },
  findings: [gap, broken],
  remediations: {
    [gap.id]: {
      findingId: gap.id,
      workflow: 'research',
      status: 'queued',
      actions: [{ type: 'research', label: 'Research topic', destructive: false }],
      reason: 'gap',
    },
    [broken.id]: {
      findingId: broken.id,
      workflow: 'fix',
      status: 'awaiting-approval',
      actions: [{ type: 'fix', label: 'Fix issue', destructive: false }],
      reason: 'broken link',
    },
  },
  recentOutcomes: {},
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

let briefCalls = 0;
let cancelCalls = 0;
/** `/api/jobs?status=pending` 的返回；默认无在途 job。 */
let pendingJobs: unknown[] = [];

function researchIngestJob(): Record<string, unknown> {
  return {
    id: 'ingest-1',
    type: 'ingest',
    status: 'pending',
    subjectId: SUBJECT_ID,
    paramsJson: JSON.stringify({
      subjectId: SUBJECT_ID,
      remediationContext: { lintJobId: 'lint-1', findingIds: [gap.id], action: 'research' },
    }),
    resultJson: null,
    createdAt: '2026-09-11T00:01:00.000Z',
    startedAt: null,
    completedAt: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    attemptCount: 0,
  };
}

function installFetch(): void {
  briefCalls = 0;
  cancelCalls = 0;
  pendingJobs = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : String(input);
    if (url.startsWith('/api/jobs/') && url.endsWith('/cancel')) {
      cancelCalls += 1;
      return json({ id: 'ingest-1', status: 'failed' });
    }
    if (url.startsWith('/api/jobs')) {
      return json(url.includes('status=pending') ? pendingJobs : []);
    }
    if (url.startsWith('/api/health/remediations')) return new Promise<Response>(() => {});
    if (url.startsWith('/api/research-backlog')) return json({ entries: [] });
    if (url.startsWith('/api/settings')) return json({ webSearchApiKey: '' });
    if (url.startsWith('/api/research/brief')) {
      briefCalls += 1;
      return json({ briefs: ['聚焦 tokio 与 async-std 的调度模型对比'] });
    }
    if (url.startsWith('/api/lint/latest')) return json(snapshot);
    throw new Error(`unexpected fetch: ${url}`);
  }));
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['lint-latest', SUBJECT_ID], snapshot);
  return render(
    <QueryClientProvider client={client}>
      <HealthView />
    </QueryClientProvider>,
  );
}

describe('Health 逐条研究：弹窗取消后行内入口', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    useUIStore.getState().setCurrentSubject({ id: SUBJECT_ID, slug: 'general' });
    installFetch();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('工具栏不再有「自定义研究」入口：主动研究已迁到采集页的「研究主题」Tab，逐条「研究主题」仍在', async () => {
    mount();
    await screen.findByRole('button', { name: 'Research topic' });
    expect(screen.queryByRole('button', { name: 'Custom research' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Research topic' })).toBeNull();
  });

  it('手动点开「研究主题」生成提示词后取消：行内改显示「查看提示词」，再点开不重新生成', async () => {
    mount();

    const research = await screen.findByRole('button', { name: 'Research topic' });
    await waitFor(() => expect((research as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(research);
    await waitFor(() => expect(briefCalls).toBe(1));
    const textarea = await screen.findByRole('textbox', { name: /brief/i });
    await waitFor(() =>
      expect((textarea as HTMLTextAreaElement).value).toContain('tokio'),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    const view = await screen.findByRole('button', { name: 'View brief' });
    expect(screen.queryByRole('button', { name: 'Research topic' })).toBeNull();

    // 已暂存：再点开直接回填，不再打 /api/research/brief
    fireEvent.click(view);
    const reopened = await screen.findByRole('textbox', { name: /brief/i });
    expect((reopened as HTMLTextAreaElement).value).toContain('tokio');
    expect(briefCalls).toBe(1);
  });

  it('采集在途（research context 的 ingest job）：行内不再渲染可点的「研究主题」，原位切成 Stop', async () => {
    // 已经进入研究的主题不该能再点一次：不勾联网的提示词采集和联网候选确认后的多源采集
    // 都是 ingest job，只认 type === 'research' 会让这段时间的行内门控整个落空。
    pendingJobs = [researchIngestJob()];
    mount();

    const stop = await screen.findByRole('button', { name: 'Stop job' });
    expect((stop as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Research topic' })).toBeNull();
  });

  it('行内 Stop 掉采集 job 后：cancelling 不留残留，下一个在途 job 的 Stop 仍可点', async () => {
    // 研究类 job 不占 SSE 观察头（状态由服务端在途事实驱动），settleActionJob 永远不会
    // 为这一行清 cancelling —— 不在取消路径上自己清，这条 finding 之后的 Stop 会永久
    // 渲染成 loading + disabled，新任务既停不掉也没法再操作。
    pendingJobs = [researchIngestJob()];
    mount();

    fireEvent.click(await screen.findByRole('button', { name: 'Stop job' }));
    await waitFor(() => expect(cancelCalls).toBe(1));

    // 取消落地后换成下一个在途 job（例如用户又发起了一次研究）
    pendingJobs = [{ ...researchIngestJob(), id: 'research-2', type: 'research' }];
    await waitFor(async () => {
      const next = await screen.findByRole('button', { name: 'Stop job' });
      expect((next as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it('提交窗口内（POST 未回）运行态文案照常出现：targetKey 的分隔符与解析口径必须同源', async () => {
    // submittingTargets 的键由 targetKey 拼、由 workflowBusyActions 拆。两处分隔符写的是
    // 不同字符时拆不出 action，这段窗口的活动文案与按钮 loading 会整个哑掉——分隔符是不可见
    // 字符，两份定义漂移不会有任何编译期或视觉信号。
    mount();

    const fix = await screen.findByRole('button', { name: 'Fix issue' });
    await waitFor(() => expect((fix as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(fix);

    expect(await screen.findByText('Fixing issues…')).toBeTruthy();
  });

  it('提示词弹窗经 portal 挂到 body：不当 WorkspacePage 的 space-y 子元素（否则 fixed 遮罩被 margin-top 顶偏、盖不住页头）', async () => {
    const { container } = mount();

    const research = await screen.findByRole('button', { name: 'Research topic' });
    await waitFor(() => expect((research as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(research);

    const dialog = await screen.findByRole('dialog');
    const overlay = dialog.closest('[role="presentation"]');
    expect(overlay).not.toBeNull();
    // 挂载点必须是 body 直下：留在页面容器里就会继承 space-y-* 的 margin。
    expect(overlay!.parentElement).toBe(document.body);
    expect(container.contains(dialog)).toBe(false);
  });
});
