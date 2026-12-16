import { describe, expect, it } from 'vitest';
import type {
  EnrichedLintFinding,
  Job,
  LintLatestResult,
  RemediationContext,
  ResearchRunView,
} from '@/lib/contracts';
import {
  buildHealthSnapshot,
  MAX_REMEDIATION_JOBS,
} from '../remediation-status';

const LINT_RAN_AT = '2026-07-13T12:00:00.000Z';
const BEFORE_LINT = '2026-07-13T11:59:00.000Z';
const AFTER_LINT = '2026-07-13T12:01:00.000Z';

function finding(
  id: string,
  overrides: Partial<EnrichedLintFinding> = {},
): EnrichedLintFinding {
  return {
    id,
    subjectId: 'subject-1',
    subjectSlug: 'general',
    type: 'broken-link',
    severity: 'warning',
    pageSlug: `${id}-page`,
    description: `${id} description`,
    suggestedFix: null,
    ...overrides,
  };
}

function lint(
  findings: EnrichedLintFinding[],
  overrides: Partial<LintLatestResult> = {},
): LintLatestResult {
  return {
    jobId: 'lint-current',
    ranAt: LINT_RAN_AT,
    bySeverity: {
      critical: findings.filter((item) => item.severity === 'critical').length,
      warning: findings.filter((item) => item.severity === 'warning').length,
      info: findings.filter((item) => item.severity === 'info').length,
    },
    findings,
    ...overrides,
  };
}

function job(overrides: Partial<Job> & { id: string }): Job {
  const action = overrides.type === 'curate'
    ? 'curate'
    : overrides.type === 'research'
      ? 'research'
      : overrides.type === 'ingest'
        ? 're-ingest'
        : 'fix';
  const context: RemediationContext = {
    lintJobId: 'lint-previous',
    findingIds: [overrides.id],
    action,
  };

  return {
    type: 'fix',
    status: 'pending',
    subjectId: 'subject-1',
    paramsJson: JSON.stringify({ remediationContext: context }),
    resultJson: null,
    createdAt: BEFORE_LINT,
    startedAt: null,
    completedAt: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    attemptCount: 0,
    ...overrides,
  };
}

function remediationJob(
  id: string,
  findingIds: string[],
  overrides: Partial<Job> & { action?: RemediationContext['action'] } = {},
): Job {
  const action = overrides.action ?? 'fix';
  const type = action === 're-ingest' ? 'ingest' : action;
  return job({
    id,
    type,
    paramsJson: JSON.stringify({
      remediationContext: {
        lintJobId: 'lint-previous',
        findingIds,
        action,
      } satisfies RemediationContext,
    }),
    ...overrides,
  });
}

const cleanResult = (writes: number, semanticStatus = 'not-needed') =>
  JSON.stringify({
    writes,
    postconditionStatus: 'clean',
    semanticStatus,
  });

const RESEARCH_CANDIDATE = {
  url: 'https://example.com',
  title: 'Example source',
  snippet: 'Example snippet',
  score: 3,
  reason: 'Relevant evidence',
};

function researchRun(
  status: ResearchRunView['status'],
  overrides: Partial<ResearchRunView> = {},
): ResearchRunView {
  return {
    id: 'run-1',
    subjectId: 'subject-1',
    researchJobId: 'job-1',
    origin: 'findings',
    lintJobId: 'lint-previous',
    topic: null,
    topics: ['topic'],
    queries: ['query'],
    candidateSetHash: 'hash',
    status,
    version: 2,
    verificationLintJobId: status === 'verifying' ? 'lint-verification' : null,
    findings: [{
      findingId: 'finding-1',
      finding: finding('finding-1', { type: 'coverage-gap' }),
      verificationStatus: status === 'completed' ? 'fixed' : 'pending',
      verifiedAt: status === 'completed' ? AFTER_LINT : null,
      verificationFinding: null,
    }],
    candidates: [],
    approval: status === 'awaiting-approval' || status === 'dismissed' || status === 'empty'
      ? null
      : {
          id: 'approval-1',
          selectedCandidateIds: [],
          coordinatorJobId: 'coordinator-1',
          createdAt: BEFORE_LINT,
        },
    createdAt: BEFORE_LINT,
    updatedAt: AFTER_LINT,
    completedAt: ['completed', 'partial', 'failed', 'dismissed', 'empty'].includes(status)
      ? AFTER_LINT
      : null,
    error: status === 'failed' ? { message: 'failed' } : null,
    ...overrides,
  };
}

describe('buildHealthSnapshot', () => {
  it('无关联 job 时保留 router 初始状态，readOnly 只清空动作', () => {
    const current = lint([
      finding('awaiting'),
      finding('skipped', { type: 'stale-source' }),
    ]);

    const writable = buildHealthSnapshot(current, []);
    const readOnly = buildHealthSnapshot(current, [], { readOnly: true });

    expect(writable.remediations.awaiting).toMatchObject({
      workflow: 'fix',
      status: 'awaiting-approval',
      actions: [{ type: 'fix' }],
    });
    expect(writable.remediations.skipped).toMatchObject({
      workflow: 'source-review',
      status: 'skipped',
      actions: [],
    });
    expect(readOnly.remediations.awaiting).toMatchObject({
      status: 'awaiting-approval',
      actions: [],
    });
    expect(readOnly.recentOutcomes).toEqual({});
  });

  it.each([
    ['pending', 'queued'],
    ['running', 'queued'],
    ['failed', 'failed'],
  ] as const)('%s job 映射为 %s 并写入 jobId', (jobStatus, expectedStatus) => {
    const current = lint([finding('finding-1')]);
    const related = remediationJob('job-1', ['finding-1'], {
      status: jobStatus,
      completedAt: jobStatus === 'failed' ? BEFORE_LINT : null,
    });

    expect(buildHealthSnapshot(current, [related]).remediations['finding-1'])
      .toMatchObject({ status: expectedStatus, jobId: 'job-1' });
  });

  it.each([
    ['lint 尚未运行', null, BEFORE_LINT],
    ['job 无 completedAt', LINT_RAN_AT, null],
  ])('completed 非 research 在%s时保持 queued', (_name, ranAt, completedAt) => {
    const current = lint([finding('finding-1')], { ranAt });
    const related = remediationJob('job-1', ['finding-1'], {
      status: 'completed',
      completedAt,
      resultJson: cleanResult(1),
    });

    expect(buildHealthSnapshot(current, [related]).remediations['finding-1'])
      .toMatchObject({ status: 'queued', jobId: 'job-1' });
  });

  it.each([
    ['fix', 'fixed'],
    ['curate', 'fixed'],
  ] as const)(
    '%s 在 baseline 之后完成验证为 %s 时从 Health 快照移除并保留真实结果',
    (action, outcome) => {
      const current = lint([
        finding('handled', { type: action === 'curate' ? 'orphan' : 'broken-link' }),
        finding('open', { severity: 'critical' }),
      ]);
      const related = remediationJob(`${action}-1`, ['handled'], {
        action,
        status: 'completed',
        completedAt: AFTER_LINT,
        resultJson: JSON.stringify({
          writes: 1,
          postconditionStatus: 'clean',
          semanticStatus: 'not-needed',
          perFindingOutcomes: { handled: outcome },
        }),
      });

      const snapshot = buildHealthSnapshot(current, [related]);

      expect(snapshot.findings.map((item) => item.id)).toEqual(['open']);
      expect(snapshot.remediations.handled).toBeUndefined();
      expect(snapshot.recentOutcomes).toEqual({ handled: outcome });
      expect(snapshot.bySeverity).toEqual({ critical: 1, warning: 0, info: 0 });
    },
  );

  it.each(['fix', 'curate'] as const)(
    '%s 验证为 failed 时 finding 留在列表并标注 failed（未解决 ≠ 已处理）',
    (action) => {
      const current = lint([
        finding('unresolved', { type: action === 'curate' ? 'orphan' : 'broken-link', severity: 'critical' }),
        finding('open', { severity: 'info' }),
      ]);
      const related = remediationJob(`${action}-1`, ['unresolved'], {
        action,
        status: 'completed',
        completedAt: AFTER_LINT,
        resultJson: JSON.stringify({
          writes: 0,
          postconditionStatus: 'clean',
          semanticStatus: 'not-needed',
          perFindingOutcomes: { unresolved: 'failed' },
        }),
      });

      const snapshot = buildHealthSnapshot(current, [related]);

      expect(snapshot.findings.map((item) => item.id)).toEqual(['unresolved', 'open']);
      expect(snapshot.remediations.unresolved).toMatchObject({
        status: 'failed',
        jobId: `${action}-1`,
      });
      // 留在列表的 finding 不该在近期摘要里重复出现
      expect(snapshot.recentOutcomes).toEqual({});
      expect(snapshot.bySeverity).toEqual({ critical: 1, warning: 0, info: 1 });
    },
  );

  it.each(['fix', 'curate'] as const)(
    '%s 在 baseline 之后验证为 skipped 时 finding 留在列表并标注 skipped（未触达 ≠ 已处理）',
    (action) => {
      const current = lint([
        finding('untouched', { type: action === 'curate' ? 'orphan' : 'broken-link', severity: 'info' }),
        finding('open', { severity: 'critical' }),
      ]);
      const related = remediationJob(`${action}-1`, ['untouched'], {
        action,
        status: 'completed',
        completedAt: AFTER_LINT,
        resultJson: JSON.stringify({
          writes: 0,
          postconditionStatus: 'clean',
          semanticStatus: 'not-needed',
          perFindingOutcomes: { untouched: 'skipped' },
        }),
      });

      const snapshot = buildHealthSnapshot(current, [related]);

      expect(snapshot.findings.map((item) => item.id)).toEqual(['untouched', 'open']);
      expect(snapshot.remediations.untouched).toMatchObject({
        status: 'skipped',
        jobId: `${action}-1`,
      });
      // 已可见的 finding 不该在近期摘要里重复出现
      expect(snapshot.recentOutcomes).toEqual({});
      expect(snapshot.bySeverity).toEqual({ critical: 1, warning: 0, info: 1 });
    },
  );

  it('job-level 兼容路径（无 perFindingOutcomes、零写入）的 skipped 同样保持可见', () => {
    const current = lint([finding('legacy-skip', { type: 'orphan', severity: 'info' })]);
    const related = remediationJob('curate-legacy', ['legacy-skip'], {
      action: 'curate',
      status: 'completed',
      completedAt: AFTER_LINT,
      resultJson: cleanResult(0),
    });

    const snapshot = buildHealthSnapshot(current, [related]);

    expect(snapshot.findings.map((item) => item.id)).toEqual(['legacy-skip']);
    expect(snapshot.remediations['legacy-skip']).toMatchObject({ status: 'skipped' });
    expect(snapshot.recentOutcomes).toEqual({});
  });

  it('Research 的 skipped 仍隐藏——dismissed run 是用户显式忽略，不是未触达', () => {
    const gap = finding('gap', { type: 'coverage-gap' });
    const current = lint([gap]);
    const related = remediationJob('research-1', ['gap'], {
      action: 'research',
      status: 'completed',
      completedAt: AFTER_LINT,
      resultJson: JSON.stringify({ candidates: [] }),
    });
    const run = researchRun('dismissed', {
      researchJobId: 'research-1',
      findings: [{
        findingId: 'gap',
        finding: gap,
        verificationStatus: 'pending',
        verifiedAt: null,
        verificationFinding: null,
      }],
    });

    const snapshot = buildHealthSnapshot(current, [related], { researchRuns: [run] });

    expect(snapshot.findings).toEqual([]);
    expect(snapshot.recentOutcomes).toEqual({ gap: 'skipped' });
  });

  /**
   * 载荷取自 2026-07-28 真实 `data/wiki.db`：world-history 的 `mongol-empire` orphan 被
   * Tidy 处置三次，每次都是 `writes:0` / `touchedSlugs:[]` / `skipped`。此处不连真实 DB
   * （那会随后续操作漂移），只固化当时记录的字段。
   */
  it('回归：mongol-empire orphan 在 Tidy 刚完成的时序下依然可见且为 skipped', () => {
    const ORPHAN_ID = '6f79135a21596a7bf98256ee1bd9972dc46349cf61b026e6abde00495e358ded';
    const SUBJECT_ID = '5691a847-7774-471b-bc3d-6c221c4882c1';
    const BASELINE_LINT_JOB = 'b1cf6556-938b-4965-bd42-58143a991c63';
    const CURATE_JOB = 'e97dbcfd-6b74-45d1-939e-d13556b4ddb3';
    const LINT_RAN = '2026-07-28T11:51:24.000Z';
    const CURATE_COMPLETED = '2026-07-28T11:59:28.145Z';

    const orphan: EnrichedLintFinding = {
      id: ORPHAN_ID,
      subjectId: SUBJECT_ID,
      subjectSlug: 'world-history',
      type: 'orphan',
      severity: 'info',
      pageSlug: 'mongol-empire',
      description: 'Orphan page: "mongol-empire" in subject "world-history" has no inbound links.',
      suggestedFix: "Link to this page from at least one related page, or from the subject's index page.",
    };
    const current = lint([orphan], { jobId: BASELINE_LINT_JOB, ranAt: LINT_RAN });
    const tidy = job({
      id: CURATE_JOB,
      type: 'curate',
      subjectId: SUBJECT_ID,
      status: 'completed',
      completedAt: CURATE_COMPLETED,
      paramsJson: JSON.stringify({
        scope: 'pages',
        slugs: ['mongol-empire'],
        subjectId: SUBJECT_ID,
        remediationContext: {
          lintJobId: BASELINE_LINT_JOB,
          findingIds: [ORPHAN_ID],
          action: 'curate',
        } satisfies RemediationContext,
      }),
      resultJson: JSON.stringify({
        merge: 0, split: 0, delete: 0, create: 0, update: 0, writes: 0,
        postconditionStatus: 'clean',
        residualCount: 0,
        semanticStatus: 'not-needed',
        perFindingOutcomes: { [ORPHAN_ID]: 'skipped' },
      }),
    });

    const snapshot = buildHealthSnapshot(current, [tidy]);

    // Tidy 完成时间晚于 baseline lint —— 改动前这正是「被隐藏、看起来修好了」的时序
    expect(snapshot.findings.map((item) => item.id)).toEqual([ORPHAN_ID]);
    expect(snapshot.remediations[ORPHAN_ID]).toMatchObject({
      workflow: 'curate',
      status: 'skipped',
      jobId: CURATE_JOB,
    });
    expect(snapshot.bySeverity).toEqual({ critical: 0, warning: 0, info: 1 });
  });

  it('completed 结果损坏时不把 finding 误判为已完成验证', () => {
    const current = lint([finding('finding-1')]);
    const related = remediationJob('fix-1', ['finding-1'], {
      status: 'completed',
      completedAt: AFTER_LINT,
      resultJson: '{',
    });

    const snapshot = buildHealthSnapshot(current, [related]);

    expect(snapshot.findings.map((item) => item.id)).toEqual(['finding-1']);
    expect(snapshot.remediations['finding-1']).toMatchObject({ status: 'failed' });
  });

  it('新 lint 再次发现同一 finding 时覆盖旧 fixed 结果并重新展示', () => {
    const current = lint([finding('finding-1')]);
    const related = remediationJob('fix-1', ['finding-1'], {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify({
        writes: 1,
        postconditionStatus: 'clean',
        semanticStatus: 'not-needed',
        perFindingOutcomes: { 'finding-1': 'fixed' },
      }),
    });

    const snapshot = buildHealthSnapshot(current, [related]);

    expect(snapshot.findings.map((item) => item.id)).toEqual(['finding-1']);
    expect(snapshot.remediations['finding-1']).toMatchObject({ status: 'failed' });
  });

  it.each([
    ['合法非空 candidates', JSON.stringify({ candidates: [RESEARCH_CANDIDATE] }), 'awaiting-approval'],
    ['空 candidates', JSON.stringify({ candidates: [] }), 'skipped'],
    ['缺失 candidates', JSON.stringify({ topics: ['topic'] }), 'failed'],
    ['candidates 非数组', JSON.stringify({ candidates: {} }), 'failed'],
    ['candidate 为 null', JSON.stringify({ candidates: [null] }), 'failed'],
    ['candidate 缺字段', JSON.stringify({ candidates: [{ ...RESEARCH_CANDIDATE, title: undefined }] }), 'failed'],
    ['candidate 字段类型错误', JSON.stringify({ candidates: [{ ...RESEARCH_CANDIDATE, score: '3' }] }), 'failed'],
    ['损坏结果', '{', 'failed'],
  ] as const)('completed research 的%s立即映射到预期状态', (_name, resultJson, status) => {
    const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
    const related = remediationJob('job-1', ['finding-1'], {
      action: 'research',
      status: 'completed',
      completedAt: AFTER_LINT,
      resultJson,
    });

    const snapshot = buildHealthSnapshot(current, [related]);
    if (status === 'skipped') {
      expect(snapshot.findings).toEqual([]);
      expect(snapshot.remediations['finding-1']).toBeUndefined();
      expect(snapshot.recentOutcomes).toEqual({ 'finding-1': 'skipped' });
    } else {
      expect(snapshot.remediations['finding-1'])
        .toMatchObject({ status, jobId: 'job-1' });
    }
  });

  it.each([
    ['awaiting-approval', 'awaiting-approval'],
    ['importing', 'queued'],
    ['verifying', 'queued'],
    ['dismissed', 'skipped'],
    ['empty', 'skipped'],
  ] as const)('持久化 Research run 的 %s 映射为 %s', (runStatus, expected) => {
    const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
    const related = remediationJob('job-1', ['finding-1'], {
      action: 'research',
      status: 'completed',
      completedAt: AFTER_LINT,
      resultJson: JSON.stringify({ runId: 'run-1' }),
    });

    const snapshot = buildHealthSnapshot(current, [related], {
      researchRuns: [researchRun(runStatus)],
    });
    if (runStatus === 'dismissed' || runStatus === 'empty') {
      expect(snapshot.findings).toEqual([]);
      expect(snapshot.remediations['finding-1']).toBeUndefined();
      expect(snapshot.recentOutcomes).toEqual({ 'finding-1': 'skipped' });
    } else {
      expect(snapshot.remediations['finding-1'])
        .toMatchObject({ status: expected, jobId: 'job-1' });
    }
  });

  it.each([
    ['有页面产出', JSON.stringify({ pagesCreated: ['rust-async'], pagesUpdated: [], linksAdded: 2, commitSha: 'sha' }), 'fixed'],
    ['只更新既有页', JSON.stringify({ pagesCreated: [], pagesUpdated: ['rust-async'], linksAdded: 1, commitSha: 'sha' }), 'fixed'],
    ['零产出', JSON.stringify({ pagesCreated: [], pagesUpdated: [], linksAdded: 0, commitSha: 'sha' }), 'failed'],
    ['结果损坏', '{', 'failed'],
  ] as const)('提示词采集（research context 的 ingest job，无 run）%s → %s', (_name, resultJson, expected) => {
    // 不勾联网那条路没有 research run，此前一律掉进 researchOutcome（结果里没有 candidates）判 failed，
    // 采集成功也显示「失败」。判据改为 ingest 自己的写入结果：写出了页就算已处置。
    const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
    const promptIngest = remediationJob('prompt-ingest', ['finding-1'], {
      action: 'research',
      type: 'ingest',
      status: 'completed',
      createdAt: AFTER_LINT,
      completedAt: AFTER_LINT,
      resultJson,
    });

    const snapshot = buildHealthSnapshot(current, [promptIngest], { researchRuns: [] });

    if (expected === 'fixed') {
      // fixed 才移除并进近期摘要
      expect(snapshot.findings).toEqual([]);
      expect(snapshot.recentOutcomes).toEqual({ 'finding-1': 'fixed' });
    } else {
      // 零产出/损坏结果留在列表可重试，不谎报已处理
      expect(snapshot.findings.map((item) => item.id)).toEqual(['finding-1']);
      expect(snapshot.remediations['finding-1']).toMatchObject({ status: 'failed', jobId: 'prompt-ingest' });
      expect(snapshot.recentOutcomes).toEqual({});
    }
  });

  it('多源 ingest job 成为最新 context job：状态仍按 run 派生，不退化成 failed', () => {
    // 候选确认后建的多源 ingest job 继承了同一份 remediationContext，会顶掉 research job
    // 成为该 finding 的最新 context job；run 必须能按 ingest job id 反查到，否则
    // 采集成功也会被 researchOutcome（无 candidates）判成失败。
    const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
    const researchJob = remediationJob('job-1', ['finding-1'], {
      action: 'research',
      status: 'completed',
      createdAt: BEFORE_LINT,
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify({ runId: 'run-1' }),
    });
    const ingestJob = remediationJob('ingest-1', ['finding-1'], {
      action: 'research',
      type: 'ingest',
      status: 'pending',
      createdAt: AFTER_LINT,
      resultJson: null,
    });
    const runWithIngest = (status: ResearchRunView['status']) => researchRun(status, {
      candidates: [{
        id: 'candidate-1',
        url: 'https://example.com/a',
        normalizedUrl: 'https://example.com/a',
        rank: 0,
        title: 'Candidate',
        snippet: 'snippet',
        score: 3,
        reason: null,
        decision: 'approved',
        delivery: {
          status: status === 'importing' ? 'running' : 'completed',
          sourceId: 'source-1',
          ingestJobId: 'ingest-1',
          operationIds: [],
          touchedPages: [],
          commitSha: null,
          attemptCount: 1,
          completedAt: status === 'importing' ? null : AFTER_LINT,
          error: null,
        },
      }],
    });

    const importing = buildHealthSnapshot(current, [researchJob, ingestJob], {
      researchRuns: [runWithIngest('importing')],
    });
    expect(importing.remediations['finding-1'])
      .toMatchObject({ status: 'queued', jobId: 'ingest-1', runId: 'run-1' });

    const done = buildHealthSnapshot(
      current,
      [researchJob, { ...ingestJob, status: 'completed' as const, completedAt: AFTER_LINT, resultJson: JSON.stringify({ pagesCreated: ['page-a'] }) }],
      { researchRuns: [runWithIngest('completed')] },
    );
    expect(done.findings).toEqual([]);
    expect(done.recentOutcomes).toEqual({ 'finding-1': 'fixed' });
  });

  it('awaiting-approval 的 research plan 直接携带 runId，供行内审批入口取数', () => {
    const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
    const related = remediationJob('job-1', ['finding-1'], {
      action: 'research',
      status: 'completed',
      completedAt: AFTER_LINT,
      resultJson: JSON.stringify({ runId: 'run-1' }),
    });

    const snapshot = buildHealthSnapshot(current, [related], {
      researchRuns: [researchRun('awaiting-approval')],
    });

    expect(snapshot.remediations['finding-1']).toMatchObject({
      status: 'awaiting-approval',
      jobId: 'job-1',
      runId: 'run-1',
    });
  });

  it('没有持久化 run 时不猜测 runId', () => {
    const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
    const related = remediationJob('job-1', ['finding-1'], {
      action: 'research',
      status: 'completed',
      completedAt: AFTER_LINT,
      resultJson: JSON.stringify({ candidates: [RESEARCH_CANDIDATE] }),
    });

    const snapshot = buildHealthSnapshot(current, [related], { researchRuns: [] });

    expect(snapshot.remediations['finding-1'].status).toBe('awaiting-approval');
    expect(snapshot.remediations['finding-1']).not.toHaveProperty('runId');
  });

  it('Fix plan 不携带 runId', () => {
    const current = lint([finding('finding-1', { type: 'broken-link' })]);
    const related = remediationJob('job-1', ['finding-1'], {
      action: 'fix',
      status: 'running',
    });

    const snapshot = buildHealthSnapshot(current, [related]);

    expect(snapshot.remediations['finding-1'].status).toBe('queued');
    expect(snapshot.remediations['finding-1']).not.toHaveProperty('runId');
  });

  it.each([
    ['completed', 'fixed', 'fixed'],
    ['partial', 'fixed', 'fixed'],
    ['partial', 'residual', 'failed'],
    ['failed', 'unverifiable', 'failed'],
  ] as const)(
    '持久化 Research run 的 %s/%s 使用逐 finding 验证结果 %s',
    (runStatus, verificationStatus, expected) => {
      const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
      const related = remediationJob('job-1', ['finding-1'], {
        action: 'research',
        status: 'completed',
        completedAt: AFTER_LINT,
        resultJson: JSON.stringify({ runId: 'run-1' }),
      });
      const run = researchRun(runStatus, {
        findings: [{
          findingId: 'finding-1',
          finding: finding('finding-1', { type: 'coverage-gap' }),
          verificationStatus,
          verifiedAt: AFTER_LINT,
          verificationFinding: verificationStatus === 'residual'
            ? finding('finding-1', { type: 'coverage-gap' })
            : null,
        }],
      });

      const snapshot = buildHealthSnapshot(current, [related], { researchRuns: [run] });
      expect(snapshot.findings).toEqual([]);
      expect(snapshot.remediations['finding-1']).toBeUndefined();
      expect(snapshot.recentOutcomes).toEqual({ 'finding-1': expected });
    },
  );

  it('导入阶段失败且尚未 verification 时保留原 finding 供恢复', () => {
    const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
    const related = remediationJob('job-1', ['finding-1'], {
      action: 'research',
      status: 'completed',
      completedAt: AFTER_LINT,
      resultJson: JSON.stringify({ runId: 'run-1' }),
    });
    const run = researchRun('failed');

    const snapshot = buildHealthSnapshot(current, [related], { researchRuns: [run] });

    expect(snapshot.findings.map((item) => item.id)).toEqual(['finding-1']);
    expect(snapshot.remediations['finding-1']).toMatchObject({
      status: 'failed',
      jobId: 'job-1',
    });
    expect(snapshot.recentOutcomes).toEqual({});
  });

  it('Research 终态早于新 lint 时不隐藏重新发现的 finding', () => {
    const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
    const related = remediationJob('job-1', ['finding-1'], {
      action: 'research',
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify({ runId: 'run-1' }),
    });
    const run = researchRun('completed', {
      completedAt: BEFORE_LINT,
      updatedAt: BEFORE_LINT,
    });

    const snapshot = buildHealthSnapshot(current, [related], { researchRuns: [run] });

    expect(snapshot.findings.map((item) => item.id)).toEqual(['finding-1']);
  });

  it('Research finding 消失后把已物化 fixed 计入 recent outcome', () => {
    const related = remediationJob('job-1', ['finding-1'], {
      action: 'research',
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify({ runId: 'run-1' }),
    });

    expect(buildHealthSnapshot(lint([]), [related], {
      researchRuns: [researchRun('completed')],
    }).recentOutcomes).toEqual({ 'finding-1': 'fixed' });
  });

  it.each([
    ['null', null, 'awaiting-approval'],
    ['下界 0', 0, 'awaiting-approval'],
    ['上界 3', 3, 'awaiting-approval'],
    ['负数', -1, 'failed'],
    ['小数', 1.5, 'failed'],
    ['超过上界', 4, 'failed'],
  ] as const)('completed research 的 score %s 映射到预期状态', (_name, score, status) => {
    const current = lint([finding('finding-1', { type: 'coverage-gap' })]);
    const related = remediationJob('job-1', ['finding-1'], {
      action: 'research',
      status: 'completed',
      completedAt: AFTER_LINT,
      resultJson: JSON.stringify({
        candidates: [{ ...RESEARCH_CANDIDATE, score }],
      }),
    });

    expect(buildHealthSnapshot(current, [related]).remediations['finding-1'])
      .toMatchObject({ status, jobId: 'job-1' });
  });

  it('更新 lint 后 finding 仍存在时仅可信 writes=0 跳过，其余完成结果失败', () => {
    const current = lint([
      finding('zero-writes'),
      finding('written'),
      finding('residual', { type: 'orphan' }),
      finding('reingest', { type: 'orphan-source', sourceId: 'source-1' }),
      finding('broken-result'),
    ]);
    const jobs = [
      remediationJob('fix-zero', ['zero-writes'], {
        status: 'completed', completedAt: BEFORE_LINT, resultJson: cleanResult(0),
      }),
      remediationJob('fix-written', ['written'], {
        status: 'completed', completedAt: BEFORE_LINT, resultJson: cleanResult(2),
      }),
      remediationJob('curate-residual', ['residual'], {
        action: 'curate',
        status: 'completed',
        completedAt: BEFORE_LINT,
        resultJson: JSON.stringify({ writes: 1, postconditionStatus: 'residual', semanticStatus: 'residual' }),
      }),
      remediationJob('ingest-done', ['reingest'], {
        action: 're-ingest', status: 'completed', completedAt: BEFORE_LINT, resultJson: '{}',
      }),
      remediationJob('fix-broken', ['broken-result'], {
        status: 'completed', completedAt: BEFORE_LINT, resultJson: '{',
      }),
    ];

    const snapshot = buildHealthSnapshot(current, jobs);

    expect(snapshot.remediations['zero-writes'].status).toBe('skipped');
    expect(snapshot.remediations.written.status).toBe('failed');
    expect(snapshot.remediations.residual.status).toBe('failed');
    expect(snapshot.remediations.reingest.status).toBe('failed');
    expect(snapshot.remediations['broken-result'].status).toBe('failed');
  });

  it('批量 Fix 的当前与已消失 finding 分别读取自己的 outcome', () => {
    const current = lint([finding('semantic-residual', { type: 'contradiction' })]);
    const related = remediationJob('partial-fix', ['deterministic-fixed', 'semantic-residual'], {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify({
        writes: 1,
        postconditionStatus: 'residual',
        semanticStatus: 'residual',
        perFindingOutcomes: {
          'deterministic-fixed': 'fixed',
          'semantic-residual': 'failed',
        },
      }),
    });

    const snapshot = buildHealthSnapshot(current, [related]);

    expect(snapshot.remediations['semantic-residual']).toMatchObject({
      status: 'failed',
      jobId: 'partial-fix',
    });
    expect(snapshot.recentOutcomes).toEqual({ 'deterministic-fixed': 'fixed' });
  });

  it('批量 Curate 的当前与已消失 orphan 分别读取自己的 outcome', () => {
    const current = lint([finding('orphan-residual', { type: 'orphan' })]);
    const related = remediationJob('partial-curate', ['orphan-fixed', 'orphan-residual'], {
      action: 'curate',
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify({
        writes: 1,
        postconditionStatus: 'residual',
        semanticStatus: 'not-needed',
        perFindingOutcomes: {
          'orphan-fixed': 'fixed',
          'orphan-residual': 'failed',
        },
      }),
    });

    const snapshot = buildHealthSnapshot(current, [related]);

    expect(snapshot.remediations['orphan-residual']).toMatchObject({
      status: 'failed',
      jobId: 'partial-curate',
    });
    expect(snapshot.recentOutcomes).toEqual({ 'orphan-fixed': 'fixed' });
  });

  it.each([
    ['容器损坏', []],
    ['自身状态未知', { 'resolved-finding': 'unknown' }],
    ['缺少自身键', { 'other-finding': 'failed' }],
  ])('Fix perFindingOutcomes %s 时回退旧 job-level 结果', (_name, perFindingOutcomes) => {
    const related = remediationJob('legacy-compatible-fix', ['resolved-finding'], {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify({
        writes: 1,
        postconditionStatus: 'clean',
        semanticStatus: 'not-needed',
        perFindingOutcomes,
      }),
    });

    expect(buildHealthSnapshot(lint([]), [related]).recentOutcomes)
      .toEqual({ 'resolved-finding': 'fixed' });
  });

  it.each([
    ['容器损坏', []],
    ['自身状态未知', { 'resolved-orphan': 'unknown' }],
    ['缺少自身键', { 'other-orphan': 'failed' }],
  ])('Curate perFindingOutcomes %s 时回退旧 job-level 结果', (_name, perFindingOutcomes) => {
    const related = remediationJob('legacy-compatible-curate', ['resolved-orphan'], {
      action: 'curate',
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify({
        writes: 1,
        postconditionStatus: 'clean',
        semanticStatus: 'not-needed',
        perFindingOutcomes,
      }),
    });

    expect(buildHealthSnapshot(lint([]), [related]).recentOutcomes)
      .toEqual({ 'resolved-orphan': 'fixed' });
  });

  it.each([
    ['postcondition residual', { writes: 0, postconditionStatus: 'residual', semanticStatus: 'not-needed' }],
    ['semantic failed', { writes: 0, postconditionStatus: 'clean', semanticStatus: 'failed' }],
    ['semantic residual', { writes: 0, postconditionStatus: 'clean', semanticStatus: 'residual' }],
  ])('当前 finding 的零写入遇到 %s 时优先判为 failed', (_name, result) => {
    const current = lint([finding('finding-1')]);
    const related = remediationJob('job-1', ['finding-1'], {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify(result),
    });

    expect(buildHealthSnapshot(current, [related]).remediations['finding-1'].status)
      .toBe('failed');
  });

  it.each([
    ['负数', { writes: -1, postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
    ['小数', { writes: 1.5, postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
    ['字符串', { writes: '0', postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
    ['null', { writes: null, postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
    ['缺失', { postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
    ['超过安全整数', { writes: Number.MAX_SAFE_INTEGER + 1, postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
  ])('当前 finding 拒绝%s writes', (_name, result) => {
    const current = lint([finding('finding-1')]);
    const related = remediationJob('job-1', ['finding-1'], {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify(result),
    });

    expect(buildHealthSnapshot(current, [related]).remediations['finding-1'].status)
      .toBe('failed');
  });

  it.each([
    ['缺失', { writes: 0, postconditionStatus: 'clean' }],
    ['unknown', { writes: 0, postconditionStatus: 'clean', semanticStatus: 'unknown' }],
    ['null', { writes: 0, postconditionStatus: 'clean', semanticStatus: null }],
  ])('当前 finding 的 semanticStatus %s 时零写入也判为 failed', (_name, result) => {
    const current = lint([finding('finding-1')]);
    const related = remediationJob('job-1', ['finding-1'], {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify(result),
    });

    expect(buildHealthSnapshot(current, [related]).remediations['finding-1'].status)
      .toBe('failed');
  });

  it('finding 消失后仅根据 lint 前终结的最新 job 生成保守 recentOutcomes', () => {
    const jobs = [
      remediationJob('clean-fix', ['fixed-fix'], {
        status: 'completed', completedAt: BEFORE_LINT, resultJson: cleanResult(1),
      }),
      remediationJob('clean-curate', ['fixed-curate'], {
        action: 'curate', status: 'completed', completedAt: BEFORE_LINT, resultJson: cleanResult(3, 'clean'),
      }),
      remediationJob('zero-fix', ['skipped-fix'], {
        status: 'completed', completedAt: BEFORE_LINT, resultJson: cleanResult(0),
      }),
      remediationJob('residual-fix', ['failed-residual'], {
        status: 'completed', completedAt: BEFORE_LINT,
        resultJson: JSON.stringify({ writes: 1, postconditionStatus: 'residual', semanticStatus: 'not-needed' }),
      }),
      remediationJob('semantic-fix', ['failed-semantic'], {
        status: 'completed', completedAt: BEFORE_LINT,
        resultJson: JSON.stringify({ writes: 1, postconditionStatus: 'clean', semanticStatus: 'failed' }),
      }),
      remediationJob('broken-fix', ['failed-broken'], {
        status: 'completed', completedAt: BEFORE_LINT, resultJson: '{',
      }),
      remediationJob('missing-fields', ['failed-missing'], {
        action: 'curate', status: 'completed', completedAt: BEFORE_LINT, resultJson: JSON.stringify({ writes: 1 }),
      }),
      remediationJob('reingest-done', ['fixed-reingest'], {
        action: 're-ingest', status: 'completed', completedAt: BEFORE_LINT, resultJson: null,
      }),
      remediationJob('failed-job', ['failed-job-finding'], {
        status: 'failed', completedAt: BEFORE_LINT,
      }),
      remediationJob('research-done', ['research-finding'], {
        action: 'research', status: 'completed', completedAt: BEFORE_LINT,
        resultJson: JSON.stringify({ candidates: [RESEARCH_CANDIDATE] }),
      }),
      remediationJob('late-job', ['late-finding'], {
        status: 'completed', completedAt: AFTER_LINT, resultJson: cleanResult(1),
      }),
      remediationJob('old-completed', ['latest-pending'], {
        status: 'completed', completedAt: BEFORE_LINT, resultJson: cleanResult(1),
        createdAt: '2026-07-13T10:00:00.000Z',
      }),
      remediationJob('new-pending', ['latest-pending'], {
        status: 'pending', createdAt: '2026-07-13T11:30:00.000Z',
      }),
    ];

    expect(buildHealthSnapshot(lint([]), jobs).recentOutcomes).toEqual({
      'fixed-fix': 'fixed',
      'fixed-curate': 'fixed',
      'late-finding': 'fixed',
      'skipped-fix': 'skipped',
      'failed-residual': 'failed',
      'failed-semantic': 'failed',
      'failed-broken': 'failed',
      'failed-missing': 'failed',
      'fixed-reingest': 'fixed',
      'failed-job-finding': 'failed',
    });
  });

  it.each([
    ['postcondition residual', { writes: 0, postconditionStatus: 'residual', semanticStatus: 'not-needed' }],
    ['semantic failed', { writes: 0, postconditionStatus: 'clean', semanticStatus: 'failed' }],
    ['semantic residual', { writes: 0, postconditionStatus: 'clean', semanticStatus: 'residual' }],
  ])('recent outcome 的零写入遇到 %s 时优先判为 failed', (_name, result) => {
    const related = remediationJob('job-1', ['resolved-finding'], {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify(result),
    });

    expect(buildHealthSnapshot(lint([]), [related]).recentOutcomes)
      .toEqual({ 'resolved-finding': 'failed' });
  });

  it.each([
    ['负数', { writes: -1, postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
    ['小数', { writes: 1.5, postconditionStatus: 'clean', semanticStatus: 'clean' }],
    ['字符串', { writes: '0', postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
    ['null', { writes: null, postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
    ['缺失', { postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
    ['超过安全整数', { writes: Number.MAX_SAFE_INTEGER + 1, postconditionStatus: 'clean', semanticStatus: 'not-needed' }],
  ])('recent outcome 拒绝%s writes', (_name, result) => {
    const related = remediationJob('job-1', ['resolved-finding'], {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify(result),
    });

    expect(buildHealthSnapshot(lint([]), [related]).recentOutcomes)
      .toEqual({ 'resolved-finding': 'failed' });
  });

  it.each([
    ['缺失', { writes: 0, postconditionStatus: 'clean' }],
    ['unknown', { writes: 0, postconditionStatus: 'clean', semanticStatus: 'unknown' }],
    ['null', { writes: 0, postconditionStatus: 'clean', semanticStatus: null }],
  ])('recent outcome 的 semanticStatus %s 时零写入也判为 failed', (_name, result) => {
    const related = remediationJob('job-1', ['resolved-finding'], {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: JSON.stringify(result),
    });

    expect(buildHealthSnapshot(lint([]), [related]).recentOutcomes)
      .toEqual({ 'resolved-finding': 'failed' });
  });

  it('多 ID context 为每个 finding 各生成一次 recent outcome', () => {
    const findingIds = ['finding-a', 'finding-b', 'finding-c'];
    const related = remediationJob('job-1', findingIds, {
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: cleanResult(1),
    });

    expect(buildHealthSnapshot(lint([]), [related]).recentOutcomes).toEqual({
      'finding-a': 'fixed',
      'finding-b': 'fixed',
      'finding-c': 'fixed',
    });
  });

  it('不同 subject 的相同手工 finding ID 不会互相抑制', () => {
    const current = lint([finding('manual-id', { subjectId: 'subject-1' })]);
    const otherSubject = remediationJob('job-other', ['manual-id'], {
      subjectId: 'subject-2',
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: cleanResult(1),
    });

    const snapshot = buildHealthSnapshot(current, [otherSubject]);

    expect(snapshot.remediations['manual-id'].status).toBe('awaiting-approval');
    expect(snapshot.recentOutcomes).toEqual({ 'manual-id': 'fixed' });
  });

  it('recent 同一手工 finding ID 跨 subject 时用复合键保留全部结果且不受输入顺序影响', () => {
    const subjectOne = remediationJob('job-subject-1', ['manual-id'], {
      subjectId: 'subject-1',
      status: 'completed',
      completedAt: BEFORE_LINT,
      resultJson: cleanResult(1),
    });
    const subjectTwo = remediationJob('job-subject-2', ['manual-id'], {
      subjectId: 'subject-2',
      status: 'failed',
      completedAt: BEFORE_LINT,
    });
    const expected = {
      [JSON.stringify(['subject-1', 'manual-id'])]: 'fixed',
      [JSON.stringify(['subject-2', 'manual-id'])]: 'failed',
    };

    expect(buildHealthSnapshot(lint([]), [subjectOne, subjectTwo]).recentOutcomes)
      .toEqual(expected);
    expect(buildHealthSnapshot(lint([]), [subjectTwo, subjectOne]).recentOutcomes)
      .toEqual(expected);
  });

  it('subject 隔离优先于其他 subject 的同 finding ID 新 job', () => {
    const current = lint([finding('shared-id')]);
    const own = remediationJob('own-running', ['shared-id'], {
      status: 'running',
      createdAt: '2026-07-13T10:00:00.000Z',
    });
    const other = remediationJob('other-failed', ['shared-id'], {
      subjectId: 'subject-2',
      status: 'failed',
      completedAt: BEFORE_LINT,
      createdAt: '2026-07-13T11:00:00.000Z',
    });

    expect(buildHealthSnapshot(current, [own, other]).remediations['shared-id'])
      .toMatchObject({ status: 'queued', jobId: 'own-running' });
  });

  it.each(['{', '{}', JSON.stringify({ remediationContext: { findingIds: ['finding-1'] } })])(
    '损坏或不完整 context %j 被跳过',
    (paramsJson) => {
      const current = lint([finding('finding-1')]);
      const malformed = job({ id: 'bad-context', status: 'failed', paramsJson });

      expect(buildHealthSnapshot(current, [malformed]).remediations['finding-1'])
        .toMatchObject({ status: 'awaiting-approval' });
    },
  );

  it('只扫描稳定排序后的最后 200 条，并以 createdAt/id 选择最新 job', () => {
    expect(MAX_REMEDIATION_JOBS).toBe(200);
    const current = lint([finding('finding-1')]);
    const oldestRelated = remediationJob('old-related', ['finding-1'], {
      status: 'failed',
      createdAt: '2026-07-13T00:00:00.000Z',
      completedAt: BEFORE_LINT,
    });
    const fillers = Array.from({ length: MAX_REMEDIATION_JOBS }, (_, index) =>
      remediationJob(`filler-${String(index).padStart(3, '0')}`, [`other-${index}`], {
        createdAt: new Date(Date.parse('2026-07-13T01:00:00.000Z') + index).toISOString(),
      }),
    );
    const overflow = [oldestRelated, ...fillers];

    expect(buildHealthSnapshot(current, overflow).remediations['finding-1'].status)
      .toBe('awaiting-approval');
    expect(buildHealthSnapshot(current, [...overflow].reverse()))
      .toEqual(buildHealthSnapshot(current, overflow));

    const tied = [
      remediationJob('job-a', ['finding-1'], {
        status: 'failed', createdAt: AFTER_LINT, completedAt: AFTER_LINT,
      }),
      remediationJob('job-z', ['finding-1'], {
        status: 'running', createdAt: AFTER_LINT,
      }),
    ];
    expect(buildHealthSnapshot(current, tied).remediations['finding-1'])
      .toMatchObject({ status: 'queued', jobId: 'job-z' });
    expect(buildHealthSnapshot(current, [...tied].reverse()))
      .toEqual(buildHealthSnapshot(current, tied));
  });

  it('不修改 lint、findings 或 jobs 输入', () => {
    const current = lint([finding('finding-1')]);
    const jobs = [remediationJob('job-1', ['finding-1'], { status: 'running' })];
    const lintBefore = structuredClone(current);
    const jobsBefore = structuredClone(jobs);

    const snapshot = buildHealthSnapshot(current, jobs);

    expect(current).toEqual(lintBefore);
    expect(jobs).toEqual(jobsBefore);
    expect(snapshot).not.toBe(current);
    expect(snapshot.findings).toEqual(current.findings);
    expect(snapshot.findings).not.toBe(current.findings);
  });
});

it('只有从本次快照移出的真实处置才保留可追溯详情，近期计数不能生成详情', () => {
  const current = lint([finding('done'), finding('failed'), finding('skipped'), finding('none')]);
  const history = remediationJob('past', ['outside'], {
    status: 'completed',
    completedAt: BEFORE_LINT,
    resultJson: JSON.stringify({ writes: 1, perFindingOutcomes: { outside: 'fixed' } }),
  });
  const completed = remediationJob('current', ['done', 'failed', 'skipped'], {
    status: 'completed',
    completedAt: AFTER_LINT,
    resultJson: JSON.stringify({
      writes: 1,
      perFindingOutcomes: { done: 'fixed', failed: 'failed', skipped: 'skipped' },
    }),
  });
  const snapshot = buildHealthSnapshot(current, [history, completed]);
  expect(snapshot.handledFindings).toEqual([
    { finding: current.findings[0], outcome: 'fixed', jobId: 'current' },
  ]);
  expect(snapshot.findings.map((f) => f.id)).toEqual(['failed', 'skipped', 'none']);
  expect(snapshot.remediations.failed.status).toBe('failed');
  expect(snapshot.remediations.skipped.status).toBe('skipped');
  expect(snapshot.remediations.done).toBeUndefined();
  expect(buildHealthSnapshot(lint([], { jobId: 'next' }), [history, completed]).handledFindings ?? []).toEqual(
    [],
  );
});
