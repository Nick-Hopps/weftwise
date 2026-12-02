import type {
  EnrichedLintFinding,
  HealthSnapshot,
  Job,
  RemediationAction,
  RemediationActionType,
  RemediationPlan,
  ResearchRunView,
} from '@/lib/contracts';
import type { TranslationFunction } from '@/lib/i18n/translator';

export type ExecutableRemediationAction = Exclude<RemediationActionType, 'review-source'>;
export type HealthScope = 'subject' | 'all';
export interface HealthOrigin {
  generation: number;
  subjectId: string;
  scope: HealthScope;
}

export interface RecoverableHealthJob {
  jobId: string;
  workflow: ExecutableRemediationAction;
  source: 'manual' | 'remediation';
  createdAt: string;
  /** true 表示任务仍在执行；只用于状态呈现，不再据此整类禁用。 */
  blocksAction: boolean;
  /**
   * 该 job 归属的处置目标：单条 finding 用它自己的 ID，其余（批量 / manual）用
   * `BATCH_TARGET`。只决定工具栏批量按钮是否显示 Stop——行内 Stop 独立走
   * `findFindingJob`，不依赖这个推断。
   */
  target: string;
}

/**
 * 每个 workflow 可恢复的 job 列表，按 `createdAt` 升序。
 *
 * 每个 workflow 都可能有多个：批量 Research 一个主题一个 job，逐条处置则是一次点击
 * 一个 job。恢复时必须拿到**全部**，否则未被观察到的那些既看不到进度也无法 Stop。
 */
export type RecoverableHealthJobs =
  Partial<Record<ExecutableRemediationAction, RecoverableHealthJob[]>>;

export interface QueuedLintRun {
  origin: HealthOrigin;
}

type ActiveJobsResponse = {
  ok: boolean;
  json(): Promise<unknown>;
};

type ActiveJobsFetch = (url: string) => Promise<ActiveJobsResponse>;
type HealthJobCancelFetch = (url: string, init?: RequestInit) => Promise<Response>;

export type HealthActionButtonState = 'idle' | 'starting' | 'running' | 'cancelling';

export const EXECUTABLE_REMEDIATION_ACTIONS: readonly ExecutableRemediationAction[] = [
  'fix',
  'curate',
  'research',
  're-ingest',
];

export function healthActionButtonState(
  busy: boolean,
  jobId: string | null,
  cancelling: boolean,
): HealthActionButtonState {
  if (!busy) return 'idle';
  if (!jobId) return 'starting';
  return cancelling ? 'cancelling' : 'running';
}

/**
 * 处置按钮 idle 态是否禁用。
 *
 * 三个动作**互不阻塞**：worker 对非 ingest job 串行独占执行（`decideClaim`），vault 写入另有
 * vault-mutex 保护，所以点了就入队是安全的，禁用只会让用户白等。lint 运行中同样不阻塞——
 * 请求期由 `remediate` 的 409 `stale-snapshot` 守住陈旧 baseline。只有自身 in-flight
 * 才禁用，防重复提交。
 */
export function remediationButtonDisabled(input: {
  neverRun: boolean;
  targetCount: number;
  action: ExecutableRemediationAction;
  busyActions: ReadonlySet<ExecutableRemediationAction>;
  /** 刻意「接收但不使用」：调用方仍会传，单测据此守住「lint 不阻塞处置」不被改回去。 */
  lintRunning?: boolean;
}): boolean {
  return input.neverRun
    || input.targetCount === 0
    || input.busyActions.has(input.action);
}

/**
 * 每个可执行动作可能落成的 job type。
 *
 * 一个动作不止一种 job type：`re-ingest` 复用 `ingest` job，`research` 则横跨三段——
 * 检索的 `research` job、取文的 `research-import` coordinator、采集的 `ingest` job
 * （不勾联网的提示词采集直接建 ingest job，勾了联网的那条在候选确认后建多源 ingest job）。
 * 只认同名 type 会让后两段在途的那段时间判成「无人处置」，行内按钮重新可点、Stop 也
 * 找不到 job；取文窗口尤其久（逐篇联网抓取解析），再点一次就是凭空多一个 run（2026-09-12）。
 *
 * 三类 job 之间不会串味：`context.action` 才是判据，type 只是候选集合。
 */
const JOB_TYPES_BY_ACTION: Record<ExecutableRemediationAction, readonly string[]> = {
  fix: ['fix'],
  curate: ['curate'],
  research: ['research', 'research-import', 'ingest'],
  're-ingest': ['ingest'],
};

/**
 * 某个动作当前已被在途 job 覆盖的 finding 集合。
 *
 * 这是逐条门控的唯一依据：**只有落在这个集合里的 finding 才禁用自己的按钮**，
 * 不再因为「这个 action 类型有人在用」就整类禁用。服务端按 `remediationContext`
 * （sorted findingIds）算幂等键，不同 finding 建独立 job，worker 对非 ingest job
 * 串行独占执行，所以并发点击本就安全——过去的整类禁用只是让用户白等。
 *
 * 不产生覆盖的三种 job：终态（已经结束）、无 remediation context 的 manual
 * Tidy/Fix（没有 finding 范围）、以及其他动作的 job。
 */
export function coveredFindingIds(
  activeJobs: Job[],
  action: ExecutableRemediationAction,
): Set<string> {
  const covered = new Set<string>();
  for (const { context } of inFlightRemediationJobs(activeJobs, action)) {
    for (const findingId of context.findingIds) covered.add(findingId);
  }
  return covered;
}

/**
 * 覆盖某条 finding 的在途 job（含尚未开跑的 pending）。
 *
 * 行内 Stop 需要它——**pending 也要返回**，否则排队中的任务无法取消。数据源是
 * active-jobs 轮询而非客户端记账：服务端才知道全部在途 job，刷新后也不会丢。
 */
export function findFindingJob(
  activeJobs: Job[],
  action: ExecutableRemediationAction,
  findingId: string,
): { jobId: string; status: 'running' | 'pending' } | null {
  for (const { job, context } of inFlightRemediationJobs(activeJobs, action)) {
    if (context.findingIds.includes(findingId)) {
      return { jobId: job.id, status: job.status as 'running' | 'pending' };
    }
  }
  return null;
}

/** 某动作全部「在途且带合法 remediation context」的 job；manual 无 context 的不算。 */
function inFlightRemediationJobs(
  activeJobs: Job[],
  action: ExecutableRemediationAction,
): Array<{ job: Job; context: StrictRemediationContext }> {
  const expectedTypes = JOB_TYPES_BY_ACTION[action];
  const out: Array<{ job: Job; context: StrictRemediationContext }> = [];

  for (const job of activeJobs) {
    if (job.status !== 'running' && job.status !== 'pending') continue;
    if (!expectedTypes.includes(job.type)) continue;
    const context = readStrictRemediationContext(job.paramsJson);
    if (!context || context.action !== action) continue;
    out.push({ job, context });
  }

  return out;
}

/**
 * 单条 finding 的某个动作是否禁用。
 *
 * `hydrationBusy` 保持整类禁用：首次读到 active jobs 前我们不知道有什么在途，
 * 此时的禁用防的是「刷新后重复提交」，与本次要解除的同类阻塞无关（spec C4）。
 */
export function rowActionDisabled(input: {
  findingId: string;
  action: ExecutableRemediationAction;
  coveredIds: ReadonlySet<string>;
  hydrationBusy: ReadonlySet<ExecutableRemediationAction>;
  plan?: Pick<RemediationPlan, 'status' | 'workflow'>;
}): boolean {
  return input.hydrationBusy.has(input.action)
    || input.coveredIds.has(input.findingId)
    || fixSkipped(input.plan, input.action);
}

/**
 * Fix 已跑过且模型主动不改（`skipped` →「无需更改」）的 finding：再点只会得到同一个结论
 * （同一快照内服务端还会去重到那个已完成的 job，根本不建新任务），所以行内修复按钮置灰、
 * 批量修复也不计入。只针对 fix——research 的 skipped 来自 dismissed / empty run，
 * `failed` 则仍可重试。
 */
export function fixSkipped(
  plan: Pick<RemediationPlan, 'status' | 'workflow'> | undefined,
  action: RemediationActionType,
): boolean {
  return action === 'fix' && plan?.workflow === 'fix' && plan.status === 'skipped';
}

export function blockingRecoverableActions(
  jobs: RecoverableHealthJobs,
): Set<ExecutableRemediationAction> {
  const actions = new Set<ExecutableRemediationAction>();
  for (const [action, candidates] of Object.entries(jobs) as Array<
    [ExecutableRemediationAction, RecoverableHealthJob[] | undefined]
  >) {
    if (candidates?.some((candidate) => candidate.blocksAction)) actions.add(action);
  }
  return actions;
}

export async function requestHealthJobCancel(
  jobId: string,
  request: HealthJobCancelFetch,
  t: TranslationFunction,
): Promise<'cancelled' | 'already-terminal'> {
  const response = await request(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
  });
  if (response.ok) return 'cancelled';
  if (response.status === 409) return 'already-terminal';

  const payload = await response.json().catch(() => ({})) as { error?: unknown };
  throw new Error(
    typeof payload.error === 'string'
      ? payload.error
      : t('health.error.cancelStatus', { status: response.status }),
  );
}

export function isHealthOriginCurrent(current: HealthOrigin, candidate: HealthOrigin): boolean {
  return current.generation === candidate.generation
    && current.subjectId === candidate.subjectId
    && current.scope === candidate.scope;
}

/**
 * 工具栏批量入口的 target 哨兵。
 *
 * 批量按钮一次提交整个可见列表、一次只跑一批，所以它自己就是一个固定 target；
 * 逐条行用各自的 finding ID。两者是不同 target，互不占用。
 */
export const BATCH_TARGET = '\0batch';

/**
 * 同步 ref 门：React state 提交前也能拒绝**同一目标**的第二次点击。
 *
 * 键是 `action + target` 而非只有 action——逐条处置必须能并发。服务端按
 * `remediationContext` 算幂等键，不同 finding 建独立 job；worker 对非 ingest job
 * 串行独占执行。按 action 整类上锁会让「点了一条，其余同类全变灰」，那是过度保护。
 * `target` 刻意必传：给默认值等于「忘记传 = 悄悄退回整类锁」，正是这次要修的漂移。
 */
export function createActionGate() {
  const active = new Map<string, HealthOrigin>();
  const keyOf = targetKey;

  return {
    tryAcquire(
      action: ExecutableRemediationAction,
      target: string,
      origin: HealthOrigin,
    ): boolean {
      const key = keyOf(action, target);
      if (active.has(key)) return false;
      active.set(key, origin);
      return true;
    },
    release(
      action: ExecutableRemediationAction,
      target: string,
      origin: HealthOrigin,
    ): boolean {
      const key = keyOf(action, target);
      const held = active.get(key);
      if (!held || !isHealthOriginCurrent(held, origin)) return false;
      active.delete(key);
      return true;
    },
    isBusy(action: ExecutableRemediationAction, target: string): boolean {
      return active.has(keyOf(action, target));
    },
    reset(): void {
      active.clear();
    },
  };
}

/**
 * 处置目标键（`action + target`）的**唯一**拼装与解析口径。
 *
 * 分隔符用 NUL 是因为 target 可能是 finding ID 或 `BATCH_TARGET` 哨兵，两者都不含它。
 * 必须写成 `\0` 转义而不是裸字节：裸字节让 git 把整个文件当二进制（diff 显示 Bin、
 * grep 要加 `-a`），也让「拼的时候用空格、拆的时候用 NUL」这类漂移在视觉上完全无痕
 * ——`health-view` 曾各写一份，提交窗口内的运行态文案因此一直哑着（2026-09-12）。
 */
export function targetKey(action: ExecutableRemediationAction, target: string): string {
  return `${action}\0${target}`;
}

/** 从 `targetKey` 的产物取回 action；不是合法键时返回 null。 */
export function targetKeyAction(key: string): ExecutableRemediationAction | null {
  const action = key.split('\0')[0];
  return EXECUTABLE_REMEDIATION_ACTIONS.includes(action as ExecutableRemediationAction)
    ? action as ExecutableRemediationAction
    : null;
}

export function persistedBusyActions(
  snapshot: Pick<HealthSnapshot, 'findings' | 'remediations'>,
): Set<ExecutableRemediationAction> {
  const busy = new Set<ExecutableRemediationAction>();
  for (const finding of snapshot.findings) {
    const plan = snapshot.remediations[finding.id];
    if (plan?.status !== 'queued') continue;
    for (const action of plan.actions) {
      if (action.type !== 'review-source') busy.add(action.type);
    }
  }
  return busy;
}

/** subject 的 active jobs 首次成功 hydrate 前，所有可执行入口保持安全禁用。 */
export function activeJobsHydrationBusyActions(
  scope: HealthScope,
  subjectId: string,
  ready: boolean,
): Set<ExecutableRemediationAction> {
  return scope === 'subject' && !!subjectId && !ready
    ? new Set(EXECUTABLE_REMEDIATION_ACTIONS)
    : new Set();
}

/** 先读 pending 再读 running，覆盖轮询间 job 从 pending 被 claim 的窗口。 */
export async function fetchActiveHealthJobs(
  subjectId: string,
  request: ActiveJobsFetch,
): Promise<Job[]> {
  const encodedSubjectId = encodeURIComponent(subjectId);
  const pendingResponse = await request(
    `/api/jobs?status=pending&subjectId=${encodedSubjectId}`,
  );
  if (!pendingResponse.ok) throw new Error('Active jobs request failed');
  const pending = await pendingResponse.json();

  const runningResponse = await request(
    `/api/jobs?status=running&subjectId=${encodedSubjectId}`,
  );
  if (!runningResponse.ok) throw new Error('Active jobs request failed');
  const running = await runningResponse.json();

  return [
    ...(Array.isArray(pending) ? pending as Job[] : []),
    ...(Array.isArray(running) ? running as Job[] : []),
  ];
}

/**
 * 恢复 in-flight 的处置 job。
 *
 * **每个 workflow 都保留全部在途 job**，按 `createdAt` 升序（同时间按 id 升序）——
 * 逐条处置后同一 action 可以有多个在途 job（一次点击一个），只留最新一个会让其余永远
 * 观察不到、Stop 也拿不到它们的 jobId。最早优先与 worker 的 FIFO 执行顺序一致，所以
 * 队首就是真正在跑的那个。
 *
 * 快照 plan 是 active 列表短暂缺失时的兜底，已在 active 列表出现的 jobId 不重复计入。
 */
export function selectRecoverableHealthJobs(
  snapshot: Pick<HealthSnapshot, 'jobId' | 'findings' | 'remediations' | 'ranAt'>,
  activeJobs: Job[],
): RecoverableHealthJobs {
  const selected: RecoverableHealthJobs = {};
  const activeWorkflows = new Set<ExecutableRemediationAction>();
  const seenJobIds = new Set<string>();

  for (const job of activeJobs) {
    if (job.status !== 'running' && job.status !== 'pending') continue;
    const candidate = recoverableFromActiveJob(job);
    if (!candidate) continue;
    activeWorkflows.add(candidate.workflow);
    seenJobIds.add(candidate.jobId);
    selected[candidate.workflow] = [...(selected[candidate.workflow] ?? []), candidate];
  }

  for (const finding of snapshot.findings) {
    const plan = snapshot.remediations[finding.id];
    if (
      !plan?.jobId
      || seenJobIds.has(plan.jobId)
      || (plan.status !== 'queued'
        && !(plan.workflow === 'research' && plan.status === 'awaiting-approval'))
    ) continue;
    const workflow = executableWorkflow(plan.workflow);
    if (!workflow) continue;
    // active 列表已经报了这个 workflow 时不再叠加快照兜底，避免同一批被记两次。
    if (workflow !== 'research' && activeWorkflows.has(workflow)) continue;
    seenJobIds.add(plan.jobId);
    selected[workflow] = [...(selected[workflow] ?? []), {
      jobId: plan.jobId,
      workflow,
      source: 'remediation',
      createdAt: snapshot.ranAt ?? '',
      blocksAction: plan.status === 'queued',
      // 快照兜底是逐 finding 的 plan，目标就是这条 finding 自己。
      target: finding.id,
    }];
  }

  for (const candidates of Object.values(selected)) {
    candidates?.sort((left, right) => (
      left.createdAt === right.createdAt
        ? left.jobId.localeCompare(right.jobId)
        : left.createdAt.localeCompare(right.createdAt)
    ));
  }
  return selected;
}

export function healthTerminalInvalidationKeys(subjectId: string): string[][] {
  return [
    ['lint-latest', subjectId],
    ['health-active-jobs', subjectId],
  ];
}

function recoverableFromActiveJob(job: Job): RecoverableHealthJob | null {
  if (job.type === 'fix' || job.type === 'curate') {
    const context = readStrictRemediationContext(job.paramsJson);
    return {
      jobId: job.id,
      workflow: job.type,
      source: context?.action === job.type ? 'remediation' : 'manual',
      createdAt: job.createdAt,
      blocksAction: true,
      target: recoveredTarget(context, job.type),
    };
  }
  if (job.type === 'research') {
    const context = readStrictRemediationContext(job.paramsJson);
    return {
      jobId: job.id,
      workflow: 'research',
      source: context?.action === 'research' ? 'remediation' : 'manual',
      createdAt: job.createdAt,
      blocksAction: true,
      target: recoveredTarget(context, 'research'),
    };
  }
  const reingestContext = readStrictRemediationContext(job.paramsJson);
  if (job.type === 'ingest' && reingestContext?.action === 're-ingest') {
    return {
      jobId: job.id,
      workflow: 're-ingest',
      source: 'remediation',
      createdAt: job.createdAt,
      blocksAction: true,
      target: recoveredTarget(reingestContext, 're-ingest'),
    };
  }
  return null;
}

/**
 * 刷新恢复时推断 job 的处置目标。
 *
 * 只覆盖一条 finding 就归给那一条（逐条点击的形态），否则算批量。恰好只选了一条的
 * 批量会被推断成逐条——无害：它只影响工具栏是否显示 Stop，而那一条的行内 Stop 本来
 * 就该出现。
 */
function recoveredTarget(
  context: StrictRemediationContext | null,
  action: ExecutableRemediationAction,
): string {
  if (!context || context.action !== action) return BATCH_TARGET;
  return context.findingIds.length === 1 ? context.findingIds[0] : BATCH_TARGET;
}

export interface StrictRemediationContext {
  action: ExecutableRemediationAction;
  lintJobId: string;
  /**
   * 该 job 覆盖的稳定 finding ID。
   *
   * 校验规则一直都在，但返回值原本只有 `action` + `lintJobId`——**校验完就丢**，
   * 于是客户端无法知道某个在途 job 覆盖了哪些 finding，逐条门控只能退化为按 action
   * 类型整类禁用。`coveredFindingIds` 消费的就是这里。
   */
  findingIds: string[];
}

/** 严格解析 job params 里的 remediation context；任一字段不合规一律 fail closed 返回 null。 */
export function readStrictRemediationContext(
  paramsJson: string,
): StrictRemediationContext | null {
  try {
    const params: unknown = JSON.parse(paramsJson);
    if (!isRecord(params) || !isRecord(params.remediationContext)) return null;
    const context = params.remediationContext;
    if (typeof context.lintJobId !== 'string' || !context.lintJobId) return null;
    if (
      !Array.isArray(context.findingIds)
      || context.findingIds.length === 0
      || !context.findingIds.every((id) => typeof id === 'string' && id.length > 0)
    ) return null;
    const action = context.action === 'fix'
      || context.action === 'curate'
      || context.action === 'research'
      || context.action === 're-ingest'
      ? context.action
      : null;
    return action
      ? { action, lintJobId: context.lintJobId, findingIds: [...context.findingIds] }
      : null;
  } catch {
    return null;
  }
}

function executableWorkflow(workflow: string): ExecutableRemediationAction | null {
  return workflow === 'fix'
    || workflow === 'curate'
    || workflow === 'research'
    || workflow === 're-ingest'
    ? workflow
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function createLintRerunQueue() {
  let active: QueuedLintRun | null = null;
  let pending: QueuedLintRun | null = null;
  return {
    request(origin: HealthOrigin): 'start' | 'queued' | 'ignored' {
      if (!active) {
        active = { origin };
        return 'start';
      }
      if (!isHealthOriginCurrent(active.origin, origin)) return 'ignored';
      pending = { origin };
      return 'queued';
    },
    finish(origin: HealthOrigin, currentOrigin: HealthOrigin): QueuedLintRun | null {
      if (!active || !isHealthOriginCurrent(active.origin, origin)) return null;
      active = null;
      const next = pending;
      pending = null;
      return next && isHealthOriginCurrent(next.origin, currentOrigin) ? next : null;
    },
    reset(): void {
      active = null;
      pending = null;
    },
  };
}

/** 只读取服务端计划；未知 finding 或 action 不在客户端推断替代动作。 */
export function actionForFinding(
  snapshot: HealthSnapshot,
  findingId: string,
  action: RemediationActionType,
): RemediationAction | null {
  return snapshot.remediations[findingId]?.actions.find((item) => item.type === action) ?? null;
}

/**
 * 按传入顺序收集服务端明确允许执行该动作的稳定 ID。
 *
 * `findings` 是**必传的批量范围**，调用方传当前可见列表——工具栏批量动作必须与用户看到的
 * 一致：类型筛选生效时不能把筛掉的条目（或本地已删除来源的 orphan-source）一起提交。
 * 刻意不给默认值，否则「忘记传 = 悄悄退回全量」这类漂移会再次发生。
 */
export function actionFindingIds(
  snapshot: HealthSnapshot,
  action: RemediationActionType,
  findings: readonly Pick<EnrichedLintFinding, 'id'>[],
): string[] {
  return findings
    .filter((finding) => actionForFinding(snapshot, finding.id, action) !== null
      && !fixSkipped(snapshot.remediations[finding.id], action))
    .map((finding) => finding.id);
}

/** 服务端已保证集合有界；客户端必须完整统计全部近期终态。 */
export function recentOutcomeCounts(
  snapshot: Pick<HealthSnapshot, 'recentOutcomes'>,
): { fixed: number; failed: number; skipped: number } {
  const counts = { fixed: 0, failed: 0, skipped: 0 };
  for (const status of Object.values(snapshot.recentOutcomes)) {
    if (status === 'fixed' || status === 'failed' || status === 'skipped') {
      counts[status] += 1;
    }
  }
  return counts;
}

export function summarizeFixOutcomes(value: unknown): {
  fixed: number;
  failed: number;
  skipped: number;
} {
  const summary = { fixed: 0, failed: 0, skipped: 0 };
  if (!isRecord(value)) return summary;

  if (!isRecord(value.perFindingOutcomes)) return summary;

  for (const outcome of Object.values(value.perFindingOutcomes)) {
    if (outcome === 'fixed' || outcome === 'failed' || outcome === 'skipped') {
      summary[outcome] += 1;
    }
  }
  return summary;
}

export function recentOutcomeBannerTone(
  counts: { fixed: number; failed: number; skipped: number },
): 'success' | 'warning' | 'danger' {
  if (counts.failed > 0) return 'danger';
  if (counts.skipped > 0) return 'warning';
  return 'success';
}

export function nextDeleteArmed(
  current: boolean,
  event: 'arm' | 'acting' | 'action',
): boolean {
  return event === 'arm' ? !current : false;
}

export async function readDeleteSourceResult(
  response: Response,
  t: TranslationFunction,
): Promise<'deleted' | 'already-deleted'> {
  if (response.ok) return 'deleted';
  if (response.status === 404) return 'already-deleted';

  const payload = await response.json().catch(() => ({})) as { error?: unknown };
  const error = typeof payload.error === 'string' ? payload.error : null;
  if (response.status === 409 && error === 'in-flight') {
    throw new Error(t('health.error.sourceInFlight'));
  }
  if (response.status === 409 && error === 'already-referenced') {
    throw new Error(t('health.error.sourceReferenced'));
  }
  throw new Error(error ?? t('health.error.deleteSourceStatus', { status: response.status }));
}

export async function readResearchRunId(response: Response, t: TranslationFunction): Promise<string> {
  if (!response.ok) throw new Error(t('health.error.resultRequestStatus', { status: response.status }));

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new Error(t('health.error.resultResponseInvalid'));
  }
  if (
    typeof json !== 'object'
    || json === null
    || typeof (json as { resultJson?: unknown }).resultJson !== 'string'
  ) {
    throw new Error(t('health.error.resultInvalid'));
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse((json as { resultJson: string }).resultJson);
  } catch {
    throw new Error(t('health.error.resultInvalid'));
  }
  if (!isRecord(parsed) || typeof parsed.runId !== 'string' || !parsed.runId) {
    throw new Error(t('health.error.resultInvalid'));
  }
  return parsed.runId;
}

export async function readResearchRun(response: Response, t: TranslationFunction): Promise<ResearchRunView> {
  if (!response.ok) throw new Error(t('health.error.runRequestStatus', { status: response.status }));

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new Error(t('health.error.runResponseInvalid'));
  }
  const run = isRecord(json) ? json.run : null;
  if (!isResearchRunView(run)) throw new Error(t('health.error.runInvalid'));
  return run;
}

export function researchApprovalBody(
  run: Pick<ResearchRunView, 'version' | 'subjectId'>,
  candidateIds: string[],
  idempotencyKey: string,
): {
  candidateIds: string[];
  expectedVersion: number;
  idempotencyKey: string;
  subjectId: string;
} {
  return {
    candidateIds: [...candidateIds],
    expectedVersion: run.version,
    idempotencyKey,
    subjectId: run.subjectId,
  };
}

export function researchBacklogPatchBody(
  status: 'researched' | 'dismissed',
  subjectId: string,
  researchJobId?: string,
): { status: 'researched' | 'dismissed'; subjectId: string; researchJobId?: string } {
  return {
    status,
    ...(researchJobId ? { researchJobId } : {}),
    subjectId,
  };
}

const RESEARCH_RUN_STATUSES = new Set([
  'awaiting-approval',
  'importing',
  'verifying',
  'completed',
  'partial',
  'failed',
  'dismissed',
  'empty',
]);

function isResearchRunView(value: unknown): value is ResearchRunView {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== 'string'
    || !value.id
    || typeof value.subjectId !== 'string'
    || !value.subjectId
    || typeof value.researchJobId !== 'string'
    || !value.researchJobId
    || (value.origin !== 'findings' && value.origin !== 'topic')
    || typeof value.candidateSetHash !== 'string'
    || typeof value.status !== 'string'
    || !RESEARCH_RUN_STATUSES.has(value.status)
    || typeof value.version !== 'number'
    || !Number.isSafeInteger(value.version)
    || value.version < 1
    || !Array.isArray(value.findings)
    || !Array.isArray(value.candidates)
    || !Array.isArray(value.topics)
    || !value.topics.every((item) => typeof item === 'string')
    || !Array.isArray(value.queries)
    || !value.queries.every((item) => typeof item === 'string')
    || !isNullableString(value.lintJobId)
    || !isNullableString(value.topic)
    || !isNullableString(value.verificationLintJobId)
    || typeof value.createdAt !== 'string'
    || typeof value.updatedAt !== 'string'
    || !isNullableString(value.completedAt)
    || (value.error !== null && !isSafeError(value.error))
    || (value.approval !== null && !isResearchApproval(value.approval))
  ) return false;

  if (!value.candidates.every((candidate) => (
    isRecord(candidate)
    && typeof candidate.id === 'string'
    && typeof candidate.url === 'string'
    && typeof candidate.normalizedUrl === 'string'
    && typeof candidate.title === 'string'
    && typeof candidate.snippet === 'string'
    && (candidate.score === null || (
      typeof candidate.score === 'number'
      && Number.isInteger(candidate.score)
      && candidate.score >= 0
      && candidate.score <= 3
    ))
    && (candidate.reason === null || typeof candidate.reason === 'string')
    && typeof candidate.rank === 'number'
    && Number.isSafeInteger(candidate.rank)
    && (candidate.decision === 'pending'
      || candidate.decision === 'approved'
      || candidate.decision === 'rejected')
    && (candidate.delivery === null || isResearchDelivery(candidate.delivery))
  ))) return false;

  return value.findings.every((finding) => (
    isRecord(finding)
    && typeof finding.findingId === 'string'
    && isEnrichedFinding(finding.finding)
    && (finding.verificationStatus === 'pending'
      || finding.verificationStatus === 'fixed'
      || finding.verificationStatus === 'residual'
      || finding.verificationStatus === 'unverifiable')
    && isNullableString(finding.verifiedAt)
    && (finding.verificationFinding === null
      || isEnrichedFinding(finding.verificationFinding))
  ));
}

function isResearchApproval(value: unknown): boolean {
  return isRecord(value)
    && typeof value.id === 'string'
    && Array.isArray(value.selectedCandidateIds)
    && value.selectedCandidateIds.every((item) => typeof item === 'string')
    && typeof value.coordinatorJobId === 'string'
    && typeof value.createdAt === 'string';
}

function isResearchDelivery(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (value.status === 'pending'
      || value.status === 'fetching'
      || value.status === 'queued'
      || value.status === 'running'
      || value.status === 'completed'
      || value.status === 'failed')
    && isNullableString(value.sourceId)
    && isNullableString(value.ingestJobId)
    && Array.isArray(value.operationIds)
    && value.operationIds.every((item) => typeof item === 'string')
    && Array.isArray(value.touchedPages)
    && value.touchedPages.every((page) => isRecord(page)
      && typeof page.slug === 'string'
      && (page.action === 'created' || page.action === 'updated')
      && typeof page.system === 'boolean')
    && isNullableString(value.commitSha)
    && typeof value.attemptCount === 'number'
    && Number.isSafeInteger(value.attemptCount)
    && value.attemptCount >= 0
    && isNullableString(value.completedAt)
    && (value.error === null || isSafeError(value.error))
  );
}

function isEnrichedFinding(value: unknown): boolean {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.subjectId === 'string'
    && typeof value.subjectSlug === 'string'
    && typeof value.type === 'string'
    && (value.severity === 'critical' || value.severity === 'warning' || value.severity === 'info')
    && typeof value.pageSlug === 'string'
    && typeof value.description === 'string'
    && isNullableString(value.suggestedFix);
}

function isSafeError(value: unknown): boolean {
  return isRecord(value)
    && typeof value.message === 'string'
    && (value.code === undefined || typeof value.code === 'string');
}

function isNullableString(value: unknown): boolean {
  return value === null || typeof value === 'string';
}
