/**
 * 研究提示词（brief）的 sessionStorage 暂存：不落库（spec 决策 7），只在同一标签页内
 * 让「批量生成 → 手动点开」跨刷新存活。全部读写 try/catch：隐私模式/禁用存储时静默失效。
 */

export type BriefRef =
  | { kind: 'finding'; findingId: string }
  | { kind: 'topic'; topic: string };

export interface StoredBrief {
  brief: string;
  generatedAt: string;
  /** 生成失败但用户可手写时记 true，入口据此提示「生成失败」而非「已生成」。 */
  failed?: boolean;
}

export interface BriefStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function briefStorageKey(subjectId: string, ref: BriefRef): string {
  const tail = ref.kind === 'finding'
    ? `finding:${ref.findingId}`
    : `topic:${ref.topic.trim().toLowerCase().replace(/\s+/g, ' ')}`;
  return `research-brief:${subjectId}:${tail}`;
}

function defaultStorage(): BriefStorage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function readStoredBrief(
  subjectId: string,
  ref: BriefRef,
  storage: BriefStorage | null = defaultStorage(),
): StoredBrief | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(briefStorageKey(subjectId, ref));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (
      typeof value !== 'object' || value === null
      || typeof (value as StoredBrief).brief !== 'string'
      || typeof (value as StoredBrief).generatedAt !== 'string'
    ) return null;
    const stored = value as StoredBrief;
    return {
      brief: stored.brief,
      generatedAt: stored.generatedAt,
      ...(stored.failed ? { failed: true } : {}),
    };
  } catch {
    return null;
  }
}

export function writeStoredBrief(
  subjectId: string,
  ref: BriefRef,
  value: StoredBrief,
  storage: BriefStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(briefStorageKey(subjectId, ref), JSON.stringify(value));
  } catch {
    // 存储不可用：本次会话丢失可接受
  }
}

export function clearStoredBrief(
  subjectId: string,
  ref: BriefRef,
  storage: BriefStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(briefStorageKey(subjectId, ref));
  } catch {
    // ignore
  }
}

/** 批量入口刷新恢复：按 finding 读出 ready（有 brief）/ failed（生成失败待手写），缺失的不出现。 */
export function readStoredBriefStates(
  subjectId: string,
  findingIds: string[],
  storage: BriefStorage | null = defaultStorage(),
): Record<string, 'ready' | 'failed'> {
  const states: Record<string, 'ready' | 'failed'> = {};
  for (const findingId of findingIds) {
    const stored = readStoredBrief(subjectId, { kind: 'finding', findingId }, storage);
    if (!stored) continue;
    states[findingId] = stored.failed && !stored.brief.trim() ? 'failed' : 'ready';
  }
  return states;
}

/**
 * 采集页「研究主题」Tab 最近一个未提交的主题（按 subject 一份）：输入框本身只在内存里，
 * 切页面 / 刷新后靠它填回，用户才找得到按主题暂存的那份提示词。
 */
function pendingTopicKey(subjectId: string): string {
  return `research-brief-topic:${subjectId}`;
}

export function readPendingTopic(
  subjectId: string,
  storage: BriefStorage | null = defaultStorage(),
): string | null {
  if (!storage) return null;
  try {
    const topic = storage.getItem(pendingTopicKey(subjectId))?.trim();
    return topic ? topic : null;
  } catch {
    return null;
  }
}

export function writePendingTopic(
  subjectId: string,
  topic: string,
  storage: BriefStorage | null = defaultStorage(),
): void {
  const trimmed = topic.trim();
  if (!storage || !trimmed) return;
  try {
    storage.setItem(pendingTopicKey(subjectId), trimmed);
  } catch {
    // 存储不可用：本次会话丢失可接受
  }
}

export function clearPendingTopic(
  subjectId: string,
  storage: BriefStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(pendingTopicKey(subjectId));
  } catch {
    // ignore
  }
}
