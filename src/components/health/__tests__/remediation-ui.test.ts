import { describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  EnrichedLintFinding,
  HealthSnapshot,
  Job,
  RemediationActionType,
  RemediationPlan,
  ResearchRunView,
} from '@/lib/contracts';
import {
  activeJobsHydrationBusyActions,
  actionFindingIds,
  actionForFinding,
  BATCH_TARGET,
  blockingRecoverableActions,
  coveredFindingIds,
  createActionGate,
  createLintRerunQueue,
  fetchActiveHealthJobs,
  findFindingJob,
  healthActionButtonState,
  isHealthOriginCurrent,
  nextDeleteArmed,
  readDeleteSourceResult,
  readResearchRun,
  readResearchRunId,
  recentOutcomeBannerTone,
  recentOutcomeCounts,
  remediationButtonDisabled,
  persistedBusyActions,
  readStrictRemediationContext,
  rowActionDisabled,
  targetKey,
  targetKeyAction,
  EXECUTABLE_REMEDIATION_ACTIONS,
  healthTerminalInvalidationKeys,
  selectRecoverableHealthJobs,
  researchBacklogPatchBody,
  researchApprovalBody,
  requestHealthJobCancel,
  summarizeFixOutcomes,
  type ExecutableRemediationAction,
} from '../remediation-ui';
import { FindingRow, remediationStatusLabel } from '../finding-row';
import { createI18n } from '@/lib/i18n/translator';

const { t } = createI18n('en');

vi.mock('@/components/ui/tag', async () => {
  const ReactModule = await import('react');
  return {
    Tag: ({ children }: React.PropsWithChildren) => ReactModule.createElement('span', null, children),
  };
});

vi.mock('@/components/ui/button', async () => {
  const ReactModule = await import('react');
  return {
    Button: ({ children, disabled }: React.PropsWithChildren<{ disabled?: boolean }>) =>
      ReactModule.createElement('button', { disabled }, children),
    buttonVariants: () => '',
  };
});

function finding(id: string, type: EnrichedLintFinding['type']): EnrichedLintFinding {
  return {
    id,
    subjectId: 'subject-1',
    subjectSlug: 'general',
    type,
    severity: 'warning',
    pageSlug: `page-${id}`,
    description: `finding ${id}`,
    suggestedFix: null,
  };
}

function plan(
  findingId: string,
  actions: RemediationPlan['actions'],
): RemediationPlan {
  return {
    findingId,
    workflow: actions[0]?.type === 'research' ? 'research' : 'fix',
    status: 'queued',
    actions,
    reason: '由服务端计划决定',
  };
}

function job(
  id: string,
  type: Job['type'],
  params: unknown,
  createdAt: string,
): Job {
  return {
    id,
    type,
    status: 'running',
    paramsJson: JSON.stringify(params),
    resultJson: null,
    createdAt,
    startedAt: createdAt,
    completedAt: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    attemptCount: 1,
    subjectId: 'subject-1',
  };
}

const broken = finding('broken', 'broken-link');
const gap = finding('gap', 'coverage-gap');
const thinPage = finding('thin', 'thin-page');
const readonly = finding('readonly', 'orphan');

const snapshot: HealthSnapshot = {
  jobId: 'lint-1',
  ranAt: '2026-07-13T00:00:00.000Z',
  bySeverity: { critical: 0, warning: 3, info: 0 },
  // 故意让映射对象与 findings 顺序不同，验证批量顺序只服从快照 findings。
  findings: [gap, broken, readonly],
  remediations: {
    [broken.id]: plan(broken.id, [
      { type: 'fix', label: 'Fix', destructive: false },
    ]),
    [gap.id]: plan(gap.id, [
      { type: 'research', label: 'Research', destructive: false },
    ]),
    [readonly.id]: plan(readonly.id, []),
  },
  recentOutcomes: {},
};

describe('Health remediation UI helper', () => {
  it('三个处置按钮共用 idle、starting、running 与 cancelling 状态', () => {
    expect(healthActionButtonState(false, null, false)).toBe('idle');
    expect(healthActionButtonState(true, null, false)).toBe('starting');
    expect(healthActionButtonState(true, 'job-1', false)).toBe('running');
    expect(healthActionButtonState(true, 'job-1', true)).toBe('cancelling');
    expect(healthActionButtonState(false, 'stale-job', false)).toBe('idle');
  });

  it('取消处置 job 区分成功、已终态幂等收敛与可见失败', async () => {
    const requests: Array<{ url: string; method?: string }> = [];
    await expect(requestHealthJobCancel('fix/job', async (url, init) => {
      requests.push({ url, method: init?.method });
      return Response.json({ status: 'failed' });
    }, t)).resolves.toBe('cancelled');
    expect(requests).toEqual([{ url: '/api/jobs/fix%2Fjob/cancel', method: 'POST' }]);

    await expect(requestHealthJobCancel('done', async () => Response.json(
      { error: 'Cannot cancel a job with status "completed"' },
      { status: 409 },
    ), t)).resolves.toBe('already-terminal');

    await expect(requestHealthJobCancel('missing', async () => Response.json(
      { error: 'Job not found' },
      { status: 404 },
    ), t)).rejects.toThrow('Job not found');

    await expect(requestHealthJobCancel('broken', async () => new Response('', {
      status: 503,
    }), t)).rejects.toThrow('Stop request failed (503).');
  });

  it('批量 ID 只来自服务端允许的 action，并保持传入 findings 的顺序', () => {
    expect(actionFindingIds(snapshot, 'research', snapshot.findings)).toEqual([gap.id]);
    expect(actionFindingIds(snapshot, 'fix', snapshot.findings)).toEqual([broken.id]);
  });

  it('批量范围严格跟随传入的可见 findings：被筛掉的条目不参与，即使 plan 允许该 action', () => {
    const visible = [thinPage, gap];
    const filtered: HealthSnapshot = {
      ...snapshot,
      findings: [...snapshot.findings, thinPage],
      remediations: {
        ...snapshot.remediations,
        [thinPage.id]: plan(thinPage.id, [
          { type: 'research', label: 'Research', destructive: false },
        ]),
      },
    };

    // 只传 thin-page 一条 → coverage-gap 不进批量，尽管它的 plan 同样允许 research
    expect(actionFindingIds(filtered, 'research', [thinPage])).toEqual([thinPage.id]);
    // 顺序服从传入列表，而非快照 findings 顺序
    expect(actionFindingIds(filtered, 'research', visible))
      .toEqual([thinPage.id, gap.id]);
    // 传入列表里没有可执行 fix 的条目 → 空批量（按钮随之禁用）
    expect(actionFindingIds(filtered, 'fix', visible)).toEqual([]);
  });

  it('找不到 plan 或 action 时不返回客户端猜测', () => {
    expect(actionForFinding(snapshot, 'unknown', 'fix')).toBeNull();
    expect(actionForFinding(snapshot, gap.id, 'fix')).toBeNull();
  });

  it('运行时未知 action 不匹配任何计划动作', () => {
    const unknownAction = 'rebuild' as RemediationActionType;
    expect(actionForFinding(snapshot, broken.id, unknownAction)).toBeNull();
    expect(actionFindingIds(snapshot, unknownAction, snapshot.findings)).toEqual([]);
  });

  it('只读 plan 不产生任何可执行 finding ID', () => {
    expect(actionForFinding(snapshot, readonly.id, 'fix')).toBeNull();
    expect(actionForFinding(snapshot, readonly.id, 'curate')).toBeNull();
    expect(actionForFinding(snapshot, readonly.id, 'research')).toBeNull();
    expect(actionForFinding(snapshot, readonly.id, 're-ingest')).toBeNull();
  });

  it('近期结果超过 50 条时仍完整统计所有终态', () => {
    const recentOutcomes = Object.fromEntries([
      ...Array.from({ length: 55 }, (_, index) => [`fixed-${index}`, 'fixed'] as const),
      ...Array.from({ length: 7 }, (_, index) => [`failed-${index}`, 'failed'] as const),
      ...Array.from({ length: 3 }, (_, index) => [`skipped-${index}`, 'skipped'] as const),
      ['queued', 'queued'] as const,
      ['awaiting', 'awaiting-approval'] as const,
    ]);

    expect(recentOutcomeCounts({ ...snapshot, recentOutcomes })).toEqual({
      fixed: 55,
      failed: 7,
      skipped: 3,
    });
  });

  it('Fix 完成摘要按逐 finding 结果统计，不把 writes 当 fixed', () => {
    expect(summarizeFixOutcomes({
      writes: 5,
      residualCount: 7,
      perFindingOutcomes: {
        a: 'fixed', b: 'fixed', c: 'fixed',
        d: 'failed', e: 'failed', f: 'failed', g: 'failed',
        h: 'failed', i: 'failed', j: 'failed', k: 'failed',
        l: 'skipped',
      },
    })).toEqual({ fixed: 3, failed: 8, skipped: 1 });
  });

  it('Fix 完成摘要对缺失或非法逐 finding 结果保守降级', () => {
    expect(summarizeFixOutcomes({ writes: 2 })).toEqual({
      fixed: 0,
      failed: 0,
      skipped: 0,
    });
    expect(summarizeFixOutcomes(null)).toEqual({
      fixed: 0,
      failed: 0,
      skipped: 0,
    });
  });

  it('动作门同步阻止同 action 同 target 重入，同时允许不同 action 并发', () => {
    const gate = createActionGate();
    const origin = { generation: 1, subjectId: 'subject-1', scope: 'subject' as const };

    expect(gate.tryAcquire('research', BATCH_TARGET, origin)).toBe(true);
    expect(gate.tryAcquire('research', BATCH_TARGET, origin)).toBe(false);
    expect(gate.tryAcquire('fix', BATCH_TARGET, origin)).toBe(true);
    expect(gate.isBusy('research', BATCH_TARGET)).toBe(true);
    expect(gate.release('research', BATCH_TARGET, { ...origin, generation: 0 })).toBe(false);
    expect(gate.release('research', BATCH_TARGET, origin)).toBe(true);
    expect(gate.isBusy('research', BATCH_TARGET)).toBe(false);
  });

  it('动作门允许同 action 不同 target 并发，批量哨兵与逐条目标互不占用', () => {
    const gate = createActionGate();
    const origin = { generation: 1, subjectId: 'subject-1', scope: 'subject' as const };

    // 本次修复的核心断言：同一个 action 上，不同 finding 各自持锁。
    expect(gate.tryAcquire('curate', 'finding-a', origin)).toBe(true);
    expect(gate.tryAcquire('curate', 'finding-b', origin)).toBe(true);
    expect(gate.tryAcquire('curate', 'finding-a', origin)).toBe(false);
    expect(gate.isBusy('curate', 'finding-b')).toBe(true);
    expect(gate.isBusy('curate', 'finding-c')).toBe(false);

    // 工具栏批量与逐条是不同 target，不该互相占用。
    expect(gate.tryAcquire('curate', BATCH_TARGET, origin)).toBe(true);

    gate.release('curate', 'finding-a', origin);
    expect(gate.isBusy('curate', 'finding-a')).toBe(false);
    expect(gate.isBusy('curate', 'finding-b')).toBe(true);
    expect(gate.isBusy('curate', BATCH_TARGET)).toBe(true);

    gate.reset();
    expect(gate.isBusy('curate', 'finding-b')).toBe(false);
    expect(gate.isBusy('curate', BATCH_TARGET)).toBe(false);
  });

  it('origin 必须同时匹配 generation、subject 与 scope', () => {
    const current = { generation: 2, subjectId: 'subject-1', scope: 'subject' as const };
    expect(isHealthOriginCurrent(current, current)).toBe(true);
    expect(isHealthOriginCurrent(current, { ...current, generation: 1 })).toBe(false);
    expect(isHealthOriginCurrent(current, { ...current, subjectId: 'subject-2' })).toBe(false);
    expect(isHealthOriginCurrent(current, { ...current, scope: 'all' })).toBe(false);
  });

  it('近期结果 banner 按 failed、skipped、fixed 优先级选择 tone', () => {
    expect(recentOutcomeBannerTone({ fixed: 8, failed: 1, skipped: 0 })).toBe('danger');
    expect(recentOutcomeBannerTone({ fixed: 8, failed: 0, skipped: 1 })).toBe('warning');
    expect(recentOutcomeBannerTone({ fixed: 8, failed: 0, skipped: 0 })).toBe('success');
  });

  it('计划缺失时 FindingRow 只读降级且不隐藏 finding', () => {
    const html = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: broken,
      plan: undefined as never,
      onAction: () => undefined,
    }));

    expect(html).toContain('Plan unavailable');
    expect(html).toContain('Re-run the health check');
    expect(html).not.toContain('Fix issues');
  });

  it('FindingRow 展示用户态处置状态而非内部枚举', () => {
    const html = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: broken,
      plan: {
        ...plan(broken.id, [{ type: 'fix', label: 'Fix issue', destructive: false }]),
        status: 'awaiting-approval',
      },
    }));

    expect(remediationStatusLabel('awaiting-approval')).toBe('health.remediation.awaitingApproval');
    expect(html).toContain('Needs action');
    expect(html).not.toContain('awaiting-approval');
  });

  it('acting 变化或动作点击会解除删除确认状态', () => {
    expect(nextDeleteArmed(false, 'arm')).toBe(true);
    expect(nextDeleteArmed(true, 'acting')).toBe(false);
    expect(nextDeleteArmed(true, 'action')).toBe(false);
  });

  it('Delete source 区分成功、已删除与可见失败', async () => {
    await expect(readDeleteSourceResult(Response.json({ deleted: true }), t))
      .resolves.toBe('deleted');
    await expect(readDeleteSourceResult(Response.json(
      { error: 'Source not found' },
      { status: 404 },
    ), t)).resolves.toBe('already-deleted');
    await expect(readDeleteSourceResult(Response.json(
      { error: 'in-flight' },
      { status: 409 },
    ), t)).rejects.toThrow('Source cannot be deleted while its ingest job is active.');
    await expect(readDeleteSourceResult(Response.json(
      { error: 'Failed to delete source: git broke' },
      { status: 500 },
    ), t)).rejects.toThrow('Failed to delete source: git broke');
  });

  it('Research job 结果只读取 runId，并区分 HTTP、响应 JSON 与 resultJson 错误', async () => {
    await expect(readResearchRunId(new Response('', { status: 503 }), t))
      .rejects.toThrow('Research result request failed (503).');
    await expect(readResearchRunId(new Response('{', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }), t)).rejects.toThrow('Research result response is invalid.');
    await expect(readResearchRunId(Response.json({ resultJson: '{' }), t))
      .rejects.toThrow('Research result is invalid.');
    await expect(readResearchRunId(Response.json({
      resultJson: JSON.stringify({ runId: 'run-1', candidates: [] }),
    }), t)).resolves.toBe('run-1');
  });

  it('Research run 响应严格校验，批准 body 不包含 URL', async () => {
    const run = {
      id: 'run-1', subjectId: 'subject-1', researchJobId: 'research-1', origin: 'topic',
      lintJobId: null, topic: 'topic', topics: ['topic'], queries: ['query'],
      candidateSetHash: 'hash', status: 'awaiting-approval', version: 2,
      verificationLintJobId: null, findings: [], candidates: [{
        id: 'candidate-1', url: 'https://example.com', normalizedUrl: 'https://example.com/',
        title: 'Example', snippet: 'Snippet', score: 3, reason: null, rank: 0,
        decision: 'pending', delivery: null,
      }], approval: null, createdAt: '2026-07-14T00:00:00.000Z',
      updatedAt: '2026-07-14T00:00:00.000Z', completedAt: null, error: null,
    } satisfies ResearchRunView;

    await expect(readResearchRun(Response.json({ run }), t)).resolves.toEqual(run);
    await expect(readResearchRun(Response.json({ run: { ...run, candidates: [{ url: 'x' }] } }), t))
      .rejects.toThrow('Research run is invalid.');
    expect(researchApprovalBody(run, ['candidate-1'], 'key-1')).toEqual({
      candidateIds: ['candidate-1'],
      expectedVersion: 2,
      idempotencyKey: 'key-1',
      subjectId: 'subject-1',
    });
    expect(JSON.stringify(researchApprovalBody(run, ['candidate-1'], 'key-1')))
      .not.toContain('https://');
  });

  it('Research backlog PATCH body 固定携带 render 时的 subjectId', () => {
    expect(researchBacklogPatchBody('researched', 'subject-origin', 'research-1')).toEqual({
      status: 'researched',
      researchJobId: 'research-1',
      subjectId: 'subject-origin',
    });
    expect(researchBacklogPatchBody('dismissed', 'subject-origin')).toEqual({
      status: 'dismissed',
      subjectId: 'subject-origin',
    });
  });

  it('刷新恢复 busy 只消费 queued plan 的服务端可执行 action', () => {
    const queuedFix = plan(broken.id, [{ type: 'fix', label: 'Fix', destructive: false }]);
    const finishedResearch = {
      ...plan(gap.id, [{ type: 'research', label: 'Research', destructive: false }]),
      status: 'fixed' as const,
    };
    const queuedReadonly = { ...plan(readonly.id, []), status: 'queued' as const };
    const actions = persistedBusyActions({
      ...snapshot,
      remediations: {
        [broken.id]: queuedFix,
        [gap.id]: finishedResearch,
        [readonly.id]: queuedReadonly,
      },
    });

    expect([...actions]).toEqual(['fix']);
  });

  it('active jobs hydration 未成功前锁住四类 action，成功后释放', () => {
    expect([...activeJobsHydrationBusyActions('subject', 'subject-1', false)]).toEqual([
      'fix',
      'curate',
      'research',
      're-ingest',
    ]);
    expect([...activeJobsHydrationBusyActions('subject', 'subject-1', true)]).toEqual([]);
    expect([...activeJobsHydrationBusyActions('all', 'subject-1', false)]).toEqual([]);
  });

  it('active jobs 严格按 pending 后 running 顺序读取', async () => {
    const events: string[] = [];
    const jobs = await fetchActiveHealthJobs('subject / 1', async (url) => {
      events.push(`fetch:${url}`);
      const status = url.includes('status=pending') ? 'pending' : 'running';
      return {
        ok: true,
        async json() {
          events.push(`json:${status}`);
          return [job(`${status}-job`, 'fix', {}, '2026-07-13T01:00:00Z')];
        },
      };
    });

    expect(events).toEqual([
      'fetch:/api/jobs?status=pending&subjectId=subject%20%2F%201',
      'json:pending',
      'fetch:/api/jobs?status=running&subjectId=subject%20%2F%201',
      'json:running',
    ]);
    expect(jobs.map((item) => item.id)).toEqual(['pending-job', 'running-job']);
  });

  it('readStrictRemediationContext 返回已校验的 findingIds，不再校验完就丢', () => {
    expect(readStrictRemediationContext(JSON.stringify({
      subjectId: 'subject-1',
      remediationContext: {
        lintJobId: 'lint-1',
        findingIds: ['a'.repeat(64), 'b'.repeat(64)],
        action: 'curate',
      },
    }))).toEqual({
      action: 'curate',
      lintJobId: 'lint-1',
      findingIds: ['a'.repeat(64), 'b'.repeat(64)],
    });
  });

  it('readStrictRemediationContext 对残缺 context 继续 fail closed', () => {
    const cases: unknown[] = [
      { remediationContext: { lintJobId: 'lint-1', findingIds: [], action: 'fix' } },
      { remediationContext: { lintJobId: 'lint-1', findingIds: ['ok', 7], action: 'fix' } },
      { remediationContext: { lintJobId: 'lint-1', findingIds: ['ok', ''], action: 'fix' } },
      { remediationContext: { lintJobId: 'lint-1', action: 'fix' } },
      { remediationContext: { lintJobId: '', findingIds: ['ok'], action: 'fix' } },
      { remediationContext: { lintJobId: 'lint-1', findingIds: ['ok'], action: 'reshape' } },
      { subjectId: 'subject-1' },
    ];

    for (const params of cases) {
      expect(readStrictRemediationContext(JSON.stringify(params))).toBeNull();
    }
    expect(readStrictRemediationContext('not json')).toBeNull();
  });

  it('coveredFindingIds 只覆盖各 job 自己 context 里的 finding，同类不同目标互不牵连', () => {
    const jobs = [
      job('curate-a', 'curate', {
        remediationContext: { lintJobId: 'lint-1', findingIds: ['finding-a'], action: 'curate' },
      }, '2026-07-30T00:00:00.000Z'),
      job('curate-b', 'curate', {
        remediationContext: { lintJobId: 'lint-1', findingIds: ['finding-b'], action: 'curate' },
      }, '2026-07-30T00:01:00.000Z'),
    ];

    const covered = coveredFindingIds(jobs, 'curate');
    expect(covered.has('finding-a')).toBe(true);
    expect(covered.has('finding-b')).toBe(true);
    // 本次修复的核心断言：第三条 finding 不因为别人在跑而被覆盖。
    expect(covered.has('finding-c')).toBe(false);
  });

  it('coveredFindingIds 覆盖批量 job 的全部 finding，批外条目不受影响', () => {
    const jobs = [
      job('curate-batch', 'curate', {
        remediationContext: {
          lintJobId: 'lint-1',
          findingIds: ['finding-a', 'finding-b', 'finding-c'],
          action: 'curate',
        },
      }, '2026-07-30T00:00:00.000Z'),
    ];

    const covered = coveredFindingIds(jobs, 'curate');
    expect([...covered].sort()).toEqual(['finding-a', 'finding-b', 'finding-c']);
    expect(covered.has('finding-d')).toBe(false);
  });

  it('coveredFindingIds 忽略终态 job、无 context 的 manual job 与其他 action', () => {
    const context = (action: string) => ({
      remediationContext: { lintJobId: 'lint-1', findingIds: ['finding-a'], action },
    });
    const terminal = {
      ...job('done', 'curate', context('curate'), '2026-07-30T00:00:00.000Z'),
      status: 'completed' as const,
    };
    const manual = job('manual', 'curate', { subjectId: 'subject-1' }, '2026-07-30T00:00:00.000Z');
    const otherAction = job('fix-job', 'fix', context('fix'), '2026-07-30T00:00:00.000Z');

    expect(coveredFindingIds([terminal], 'curate').size).toBe(0);
    expect(coveredFindingIds([manual], 'curate').size).toBe(0);
    expect(coveredFindingIds([otherAction], 'curate').size).toBe(0);
    expect(coveredFindingIds([otherAction], 'fix').has('finding-a')).toBe(true);
  });

  it('coveredFindingIds 把带 re-ingest context 的 ingest job 归到 re-ingest', () => {
    const reingest = job('ingest-job', 'ingest', {
      remediationContext: {
        lintJobId: 'lint-1',
        findingIds: ['finding-source'],
        action: 're-ingest',
      },
    }, '2026-07-30T00:00:00.000Z');

    expect(coveredFindingIds([reingest], 're-ingest').has('finding-source')).toBe(true);
    // 普通 Ingest（无 context）不该让任何行禁用。
    const plainIngest = job('plain', 'ingest', { sourceId: 's1' }, '2026-07-30T00:00:00.000Z');
    expect(coveredFindingIds([plainIngest], 're-ingest').size).toBe(0);
  });

  it('coveredFindingIds / findFindingJob 把带 research context 的 ingest job 归到 research', () => {
    // 「研究主题」确认后落地的既可能是 research job（勾联网），也可能是 ingest job：
    // 不联网的提示词采集直接建 ingest job，联网那条在候选确认后也建多源 ingest job。
    // 只认 type === 'research' 会让这两种在途状态漏判，行内按钮重新变成可点。
    const promptIngest = job('prompt-ingest', 'ingest', {
      remediationContext: {
        lintJobId: 'lint-1',
        findingIds: ['finding-gap'],
        action: 'research',
      },
    }, '2026-09-12T00:00:00.000Z');

    // 取文阶段的 coordinator（research-import）同样属于「这条 finding 正在研究」。
    const coordinator = job('coordinator', 'research-import', {
      remediationContext: {
        lintJobId: 'lint-1',
        findingIds: ['finding-gap'],
        action: 'research',
      },
    }, '2026-09-12T00:00:30.000Z');
    expect(coveredFindingIds([coordinator], 'research').has('finding-gap')).toBe(true);

    expect(coveredFindingIds([promptIngest], 'research').has('finding-gap')).toBe(true);
    expect(findFindingJob([promptIngest], 'research', 'finding-gap')).toEqual({
      jobId: 'prompt-ingest',
      status: 'running',
    });
    // action 仍是唯一判据：research context 的 ingest job 不该被算成 re-ingest。
    expect(coveredFindingIds([promptIngest], 're-ingest').size).toBe(0);
    const reingest = job('reingest', 'ingest', {
      remediationContext: {
        lintJobId: 'lint-1',
        findingIds: ['finding-source'],
        action: 're-ingest',
      },
    }, '2026-09-12T00:01:00.000Z');
    expect(coveredFindingIds([reingest], 'research').size).toBe(0);
  });

  it('targetKey / targetKeyAction 是同源往返，非法键返回 null', () => {
    // 分隔符是不可见字符：两处各写一份必然无声漂移（health-view 曾拼空格、拆 NUL）。
    for (const action of EXECUTABLE_REMEDIATION_ACTIONS) {
      for (const target of ['finding-a', BATCH_TARGET, 'a b c']) {
        expect(targetKeyAction(targetKey(action, target))).toBe(action);
      }
    }
    expect(targetKey('fix', 'finding-a')).toBe('fix\0finding-a');
    expect(targetKeyAction('fix finding-a')).toBeNull();
    expect(targetKeyAction('nope\0finding-a')).toBeNull();
    expect(targetKeyAction('')).toBeNull();
  });

  it('rowActionDisabled 只看本行是否被覆盖，hydration 门仍整类禁用', () => {
    const covered = new Set(['finding-a']);
    const idle = new Set<ExecutableRemediationAction>();

    expect(rowActionDisabled({
      findingId: 'finding-a', action: 'curate', coveredIds: covered, hydrationBusy: idle,
    })).toBe(true);
    expect(rowActionDisabled({
      findingId: 'finding-b', action: 'curate', coveredIds: covered, hydrationBusy: idle,
    })).toBe(false);
    // hydration 未就绪时防重复提交优先，与 covered 无关（spec C4 零回归）。
    expect(rowActionDisabled({
      findingId: 'finding-b',
      action: 'curate',
      coveredIds: covered,
      hydrationBusy: new Set<ExecutableRemediationAction>(['curate']),
    })).toBe(true);
  });

  it('Fix 判为 skipped（无需更改）的行：修复按钮禁用，批量修复不计入', () => {
    const skipped = finding('skipped', 'contradiction');
    const withSkipped: HealthSnapshot = {
      ...snapshot,
      findings: [broken, skipped],
      remediations: {
        ...snapshot.remediations,
        [skipped.id]: {
          ...plan(skipped.id, [{ type: 'fix', label: 'Fix', destructive: false }]),
          status: 'skipped',
        },
      },
    };
    const idle = new Set<ExecutableRemediationAction>();
    const none = new Set<string>();

    expect(actionFindingIds(withSkipped, 'fix', withSkipped.findings)).toEqual([broken.id]);
    expect(rowActionDisabled({
      findingId: skipped.id,
      action: 'fix',
      coveredIds: none,
      hydrationBusy: idle,
      plan: withSkipped.remediations[skipped.id],
    })).toBe(true);
    // 其他状态（含 failed）仍可重试。
    expect(rowActionDisabled({
      findingId: broken.id,
      action: 'fix',
      coveredIds: none,
      hydrationBusy: idle,
      plan: { ...withSkipped.remediations[broken.id], status: 'failed' },
    })).toBe(false);
    // 只针对 fix：research 的 skipped 来自 dismissed / empty run，不受影响。
    const skippedResearch = {
      ...plan(gap.id, [{ type: 'research' as const, label: 'Research', destructive: false }]),
      status: 'skipped' as const,
    };
    expect(rowActionDisabled({
      findingId: gap.id, action: 'research', coveredIds: none, hydrationBusy: idle, plan: skippedResearch,
    })).toBe(false);
    expect(actionFindingIds(
      { ...snapshot, remediations: { ...snapshot.remediations, [gap.id]: skippedResearch } },
      'research',
      [gap],
    )).toEqual([gap.id]);
  });

  it('Delete 在途时禁用同一行的 Re-ingest action', () => {
    const orphanSource = {
      ...finding('source', 'orphan-source'),
      sourceId: 'source-1',
      sourceFilename: 'source.md',
    };
    const html = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: orphanSource,
      plan: {
        findingId: orphanSource.id,
        workflow: 're-ingest',
        status: 'queued',
        actions: [{ type: 're-ingest', label: 'Retry ingest', destructive: false }],
        reason: '重新摄入来源',
      },
      deleting: true,
      onAction: () => undefined,
      onDeleteSource: () => undefined,
    }));

    expect(html).toContain('<button disabled="">Retry ingest</button>');
  });

  it('FindingRow 只看本行的 disabledActions，别的 finding 在跑不再牵连本行', () => {
    const tidyPlan: RemediationPlan = {
      findingId: readonly.id,
      workflow: 'curate',
      status: 'queued',
      actions: [{ type: 'curate', label: 'Tidy', destructive: false }],
      reason: '整理结构',
    };

    // 父级已按 finding 算过：本行没被任何在途 job 覆盖 → 可点。
    expect(renderToStaticMarkup(React.createElement(FindingRow, {
      finding: readonly,
      plan: tidyPlan,
      disabledActions: new Set<ExecutableRemediationAction>(),
      onAction: () => undefined,
    }))).toContain('<button>Curate page</button>');

    // 本行确实被覆盖时才禁用。
    expect(renderToStaticMarkup(React.createElement(FindingRow, {
      finding: readonly,
      plan: tidyPlan,
      disabledActions: new Set<ExecutableRemediationAction>(['curate']),
      onAction: () => undefined,
    }))).toContain('<button disabled="">Curate page</button>');
  });

  it('FindingRow 在本行动作运行中时原位切为 Stop，其他动作运行中不影响本行标签', () => {
    const tidyPlan: RemediationPlan = {
      findingId: readonly.id,
      workflow: 'curate',
      status: 'queued',
      actions: [{ type: 'curate', label: 'Tidy', destructive: false }],
      reason: '整理结构',
    };

    const running = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: readonly,
      plan: tidyPlan,
      runningAction: { type: 'curate', jobId: 'curate-job-1' },
      onAction: () => undefined,
      onStop: () => undefined,
    }));
    expect(running).toContain('Stop job');
    expect(running).not.toContain('Curate page');

    const otherRunning = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: readonly,
      plan: tidyPlan,
      runningAction: { type: 'fix', jobId: 'fix-job-1' },
      onAction: () => undefined,
      onStop: () => undefined,
    }));
    expect(otherRunning).toContain('Curate page');
    expect(otherRunning).not.toContain('Stop job');
  });

  it('awaiting-approval 且带 runId 时行内渲染 Review candidates，并取代重复的 Research 按钮', () => {
    const html = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: gap,
      plan: {
        findingId: gap.id,
        workflow: 'research',
        status: 'awaiting-approval',
        actions: [{ type: 'research', label: 'Research topic', destructive: false }],
        reason: '候选仍需确认',
        jobId: 'research-1',
        runId: 'run-1',
      },
      onAction: () => undefined,
      onReviewRun: () => undefined,
    }));

    expect(html).toContain('Review candidates');
    expect(html).not.toContain('Research topic');
  });

  it('批量生成提示词：generating 显示生成中并隐藏 Research 按钮；ready 渲染「查看提示词」入口；failed 提示手写', () => {
    const plan: RemediationPlan = {
      findingId: gap.id,
      workflow: 'research',
      status: 'queued',
      actions: [{ type: 'research', label: 'Research topic', destructive: false }],
      reason: 'gap',
    };
    const generating = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: gap,
      plan,
      briefState: 'generating',
      onAction: () => undefined,
      onOpenBrief: () => undefined,
    }));
    expect(generating).toContain('Generating brief');
    expect(generating).not.toContain('Research topic');

    const ready = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: gap,
      plan,
      briefState: 'ready',
      onAction: () => undefined,
      onOpenBrief: () => undefined,
    }));
    expect(ready).toContain('View brief');
    expect(ready).not.toContain('Research topic');

    const failed = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: gap,
      plan,
      briefState: 'failed',
      onAction: () => undefined,
      onOpenBrief: () => undefined,
    }));
    expect(failed).toContain('Brief failed');

    // 只读视图（未挂 onOpenBrief）不渲染入口，也不吞掉原按钮
    const readonlyRow = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: gap,
      plan,
      briefState: 'ready',
    }));
    expect(readonlyRow).not.toContain('View brief');
  });

  it('缺 runId 的 awaiting-approval 不渲染审批入口，也不猜测 run 身份', () => {
    const html = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: gap,
      plan: {
        findingId: gap.id,
        workflow: 'research',
        status: 'awaiting-approval',
        actions: [{ type: 'research', label: 'Research topic', destructive: false }],
        reason: '候选仍需确认',
        jobId: 'research-1',
      },
      onAction: () => undefined,
      onReviewRun: () => undefined,
    }));

    expect(html).not.toContain('Review candidates');
    expect(html).toContain('Research topic');
  });

  it('未挂 onReviewRun 的只读视图不渲染审批入口', () => {
    const html = renderToStaticMarkup(React.createElement(FindingRow, {
      finding: gap,
      plan: {
        findingId: gap.id,
        workflow: 'research',
        status: 'awaiting-approval',
        actions: [],
        reason: '候选仍需确认',
        jobId: 'research-1',
        runId: 'run-1',
      },
    }));

    expect(html).not.toContain('Review candidates');
  });

  it('三个处置动作互不阻塞：只有自身 in-flight 才禁用', () => {
    const busy = (...actions: ExecutableRemediationAction[]) =>
      new Set<ExecutableRemediationAction>(actions);

    // curate 在跑，fix / research 仍可点（worker 会串行排队执行）
    expect(remediationButtonDisabled({
      neverRun: false,
      targetCount: 3,
      action: 'fix',
      busyActions: busy('curate'),
    })).toBe(false);
    expect(remediationButtonDisabled({
      neverRun: false,
      targetCount: 3,
      action: 'research',
      busyActions: busy('curate', 'fix'),
    })).toBe(false);
    // 自身 in-flight 仍禁用，防重复提交
    expect(remediationButtonDisabled({
      neverRun: false,
      targetCount: 3,
      action: 'fix',
      busyActions: busy('fix'),
    })).toBe(true);
  });

  it('lint 运行中不再阻塞三个处置动作', () => {
    for (const action of ['fix', 'curate', 'research'] as const) {
      expect(remediationButtonDisabled({
        neverRun: false,
        targetCount: 1,
        action,
        busyActions: new Set(),
        lintRunning: true,
      })).toBe(false);
    }
  });

  it('从未体检或没有目标 finding 时仍禁用', () => {
    expect(remediationButtonDisabled({
      neverRun: true,
      targetCount: 3,
      action: 'fix',
      busyActions: new Set(),
    })).toBe(true);
    expect(remediationButtonDisabled({
      neverRun: false,
      targetCount: 0,
      action: 'fix',
      busyActions: new Set(),
    })).toBe(true);
  });

  it('lint busy 时同 origin 只排队一次，并在终态 drain', () => {
    const queue = createLintRerunQueue();
    const origin = { generation: 1, subjectId: 'subject-1', scope: 'subject' as const };

    expect(queue.request(origin)).toBe('start');
    expect(queue.request(origin)).toBe('queued');
    expect(queue.request(origin)).toBe('queued');
    expect(queue.finish(origin, origin)).toEqual({ origin });
    expect(queue.request(origin)).toBe('start');
  });

  it('lint pending rerun 在 current origin 改变后丢弃', () => {
    const queue = createLintRerunQueue();
    const origin = { generation: 1, subjectId: 'subject-1', scope: 'subject' as const };
    const nextOrigin = { generation: 2, subjectId: 'subject-2', scope: 'subject' as const };

    expect(queue.request(origin)).toBe('start');
    expect(queue.request(origin)).toBe('queued');
    expect(queue.request(nextOrigin)).toBe('ignored');
    expect(queue.finish(origin, nextOrigin)).toBeNull();
  });

  it('恢复 Health remediation 时只恢复原 workflow，不排队修后 lint', () => {
    const selected = selectRecoverableHealthJobs(snapshot, [
      job('fix-1', 'fix', {
        remediationContext: {
          lintJobId: 'lint-origin',
          findingIds: ['finding-1'],
          action: 'fix',
        },
      }, '2026-07-13T01:00:00Z'),
    ]);

    expect(selected.fix).toHaveLength(1);
    expect(selected.fix?.[0]).toMatchObject({
      jobId: 'fix-1',
      source: 'remediation',
    });
  });

  it('active manual Research 恢复 research workflow busy', () => {
    const selected = selectRecoverableHealthJobs(snapshot, [
      job('research-manual', 'research', { topic: 'Graph RAG' }, '2026-07-13T01:00:00Z'),
    ]);

    expect(selected.research?.[0]).toMatchObject({
      jobId: 'research-manual',
      source: 'manual',
    });
  });

  it('批量拆出的多个 active research job 全部恢复，而不是只留最新一个', () => {
    const selected = selectRecoverableHealthJobs(snapshot, [
      job('research-1', 'research', {
        remediationContext: { lintJobId: 'lint-origin', findingIds: ['f1'], action: 'research' },
      }, '2026-07-13T01:00:00Z'),
      job('research-2', 'research', {
        remediationContext: { lintJobId: 'lint-origin', findingIds: ['f2'], action: 'research' },
      }, '2026-07-13T01:00:01Z'),
      job('research-3', 'research', {
        remediationContext: { lintJobId: 'lint-origin', findingIds: ['f3'], action: 'research' },
      }, '2026-07-13T01:00:02Z'),
    ]);

    expect(selected.research?.map((item) => item.jobId).sort())
      .toEqual(['research-1', 'research-2', 'research-3']);
    expect(selected.research?.every((item) => item.blocksAction)).toBe(true);
  });

  it('同一 research job 同时出现在 active 列表与快照 plan 时不重复计入', () => {
    const queuedResearch: HealthSnapshot = {
      ...snapshot,
      remediations: {
        ...snapshot.remediations,
        [gap.id]: {
          ...snapshot.remediations[gap.id],
          status: 'queued',
          jobId: 'research-1',
        },
      },
    };

    const selected = selectRecoverableHealthJobs(queuedResearch, [
      job('research-1', 'research', {
        remediationContext: { lintJobId: 'lint-origin', findingIds: ['f1'], action: 'research' },
      }, '2026-07-13T01:00:00Z'),
    ]);

    expect(selected.research?.map((item) => item.jobId)).toEqual(['research-1']);
  });

  it('多个 awaiting-approval Research plan 各自恢复出可读 run 的 job', () => {
    const awaitingSnapshot: HealthSnapshot = {
      ...snapshot,
      findings: [...snapshot.findings, thinPage],
      remediations: {
        ...snapshot.remediations,
        [gap.id]: {
          ...snapshot.remediations[gap.id],
          status: 'awaiting-approval',
          jobId: 'research-a',
        },
        [thinPage.id]: {
          findingId: thinPage.id,
          workflow: 'research',
          status: 'awaiting-approval',
          actions: [{ type: 'research', label: 'Research', destructive: false }],
          reason: '候选仍需确认',
          jobId: 'research-b',
        },
      },
    };

    const selected = selectRecoverableHealthJobs(awaitingSnapshot, []);

    expect(selected.research?.map((item) => item.jobId).sort())
      .toEqual(['research-a', 'research-b']);
    expect(selected.research?.every((item) => item.blocksAction)).toBe(false);
  });

  it('active 查询缺失时从 queued plan jobId 恢复 workflow', () => {
    const queuedSnapshot: HealthSnapshot = {
      ...snapshot,
      remediations: {
        ...snapshot.remediations,
        [broken.id]: {
          ...snapshot.remediations[broken.id],
          status: 'queued',
          jobId: 'fix-from-plan',
        },
      },
    };

    expect(selectRecoverableHealthJobs(queuedSnapshot, []).fix?.[0]).toMatchObject({
      jobId: 'fix-from-plan',
      source: 'remediation',
      blocksAction: true,
    });
  });

  it('刷新后从 awaiting-approval Research plan 恢复完成 job 以读取 run', () => {
    const awaitingSnapshot: HealthSnapshot = {
      ...snapshot,
      remediations: {
        ...snapshot.remediations,
        [gap.id]: {
          ...snapshot.remediations[gap.id],
          status: 'awaiting-approval',
          jobId: 'research-completed',
        },
      },
    };

    expect(selectRecoverableHealthJobs(awaitingSnapshot, []).research?.[0]).toMatchObject({
      jobId: 'research-completed',
      source: 'remediation',
      blocksAction: false,
    });
  });

  it('候选弹窗关闭后，已完成 Research 恢复项不再占用动作按钮', () => {
    expect([...blockingRecoverableActions({
      fix: [{
        jobId: 'fix-running',
        workflow: 'fix',
        source: 'remediation',
        createdAt: '2026-07-21T00:00:00.000Z',
        blocksAction: true,
        target: 'finding-1',
      }],
      research: [{
        jobId: 'research-completed',
        workflow: 'research',
        source: 'remediation',
        createdAt: '2026-07-21T00:00:00.000Z',
        blocksAction: false,
        target: BATCH_TARGET,
      }],
    })]).toEqual(['fix']);
  });

  it('ingest 的非法 remediation params 不误判为 re-ingest', () => {
    const invalid = job(
      'ingest-invalid',
      'ingest',
      { remediationContext: { action: 'fix', lintJobId: 'lint-1', findingIds: ['finding-1'] } },
      '2026-07-13T01:00:00Z',
    );

    expect(selectRecoverableHealthJobs(snapshot, [invalid])['re-ingest']).toBeUndefined();
  });

  it('同 workflow 保留全部在途 job，按 createdAt 升序、同时间按 id 升序', () => {
    // 逐条处置后同一 action 可以有多个在途 job（一次点击一个），只留最新一个会让其余
    // 永远观察不到。顺序取最早优先，与 worker 的 FIFO 执行顺序一致。
    const selected = selectRecoverableHealthJobs(snapshot, [
      job('fix-c', 'fix', {}, '2026-07-13T02:00:00Z'),
      job('fix-a', 'fix', {}, '2026-07-13T01:00:00Z'),
      job('fix-b', 'fix', {}, '2026-07-13T02:00:00Z'),
    ]);

    expect(selected.fix?.map((item) => item.jobId)).toEqual(['fix-a', 'fix-b', 'fix-c']);
  });

  it('findFindingJob 定位覆盖某条 finding 的在途 job，终态与其他 action 不命中', () => {
    const jobs = [
      job('curate-a', 'curate', {
        remediationContext: { lintJobId: 'lint-1', findingIds: ['finding-a'], action: 'curate' },
      }, '2026-07-30T00:00:00.000Z'),
      {
        ...job('curate-b', 'curate', {
          remediationContext: { lintJobId: 'lint-1', findingIds: ['finding-b'], action: 'curate' },
        }, '2026-07-30T00:01:00.000Z'),
        status: 'pending' as const,
      },
      {
        ...job('curate-done', 'curate', {
          remediationContext: { lintJobId: 'lint-1', findingIds: ['finding-c'], action: 'curate' },
        }, '2026-07-30T00:02:00.000Z'),
        status: 'completed' as const,
      },
    ];

    expect(findFindingJob(jobs, 'curate', 'finding-a')).toEqual({
      jobId: 'curate-a',
      status: 'running',
    });
    // 排队中的也要能取到 jobId——否则行内 Stop 无法取消尚未开跑的任务。
    expect(findFindingJob(jobs, 'curate', 'finding-b')).toEqual({
      jobId: 'curate-b',
      status: 'pending',
    });
    expect(findFindingJob(jobs, 'curate', 'finding-c')).toBeNull();
    expect(findFindingJob(jobs, 'fix', 'finding-a')).toBeNull();
    expect(findFindingJob(jobs, 'curate', 'finding-z')).toBeNull();
  });

  it('workflow 终态同时失效 lint snapshot 与 active jobs', () => {
    expect(healthTerminalInvalidationKeys('subject-1')).toEqual([
      ['lint-latest', 'subject-1'],
      ['health-active-jobs', 'subject-1'],
    ]);
  });
});
