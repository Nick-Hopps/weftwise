/**
 * 两种服务端注入形态：单候选 child `{ runId, approvalId, candidateId }`（历史 job），
 * 多源 job `{ runId, approvalId, candidateIds[], idempotencyKey }`（研究确认后统一采集）。
 */
export function parseResearchProvenance(value: unknown):
  | { runId: string; approvalId: string; candidateId: string }
  | { runId: string; approvalId: string; candidateIds: string[] }
  | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const nonEmpty = (candidate: unknown) => typeof candidate === 'string' && candidate.trim().length > 0;
  if (
    keys.length === 3
    && keys.every((key) => ['runId', 'approvalId', 'candidateId'].includes(key))
    && [record.runId, record.approvalId, record.candidateId].every(nonEmpty)
  ) {
    return record as { runId: string; approvalId: string; candidateId: string };
  }
  if (
    keys.every((key) => ['runId', 'approvalId', 'candidateIds', 'idempotencyKey'].includes(key))
    && [record.runId, record.approvalId].every(nonEmpty)
    && Array.isArray(record.candidateIds)
    && record.candidateIds.length > 0
    && record.candidateIds.every(nonEmpty)
  ) {
    return {
      runId: record.runId as string,
      approvalId: record.approvalId as string,
      candidateIds: record.candidateIds as string[],
    };
  }
  return null;
}

/**
 * 判断这条 failed ingest 是否属于「采集失败已回滚 source」，可以凭 originUrl 重新抓取。
 *
 * Research child（带 `researchProvenance`）不走这条路：它们的 source ID 是 delivery
 * lineage 的锚，重建会与 provenance 状态机对不上，仍按既有分支处理。
 */
export function resolveRefetchTarget(
  job: { resultJson?: string | null; subjectId?: string | null },
  jobParams: Record<string, unknown> | null,
): { originUrl: string; subjectId: string } | null {
  if (!jobParams || jobParams.researchProvenance !== undefined) return null;
  const originUrl = jobParams.originUrl;
  const subjectId = job.subjectId ?? (typeof jobParams.subjectId === 'string' ? jobParams.subjectId : null);
  if (typeof originUrl !== 'string' || !originUrl || !subjectId) return null;

  // 来源删除和失败终态之间取消时，只有同事务写入、精确匹配本次 sourceId 的记录可信。
  if (typeof jobParams.sourceId === 'string' && jobParams.sourceId && jobParams.rolledBackSourceId === jobParams.sourceId) {
    return { originUrl, subjectId };
  }
  let rolledBack = false;
  try {
    const parsed: unknown = JSON.parse(job.resultJson ?? '{}');
    const error = (parsed as { error?: unknown }).error;
    rolledBack = !!error
      && typeof error === 'object'
      && (error as Record<string, unknown>).sourceRolledBack === true;
  } catch {
    // result 不可解析 → 当作没有回滚标记，保持既有 409 行为
  }
  return rolledBack ? { originUrl, subjectId } : null;
}
