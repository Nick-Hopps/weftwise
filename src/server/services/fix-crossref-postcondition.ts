/**
 * missing-crossref 的写后复检：**确定性判据，零 LLM**。
 *
 * 判据与 lint discovery 完全同源（`wikilinks.ts::hasSameSubjectLinkTo`，
 * `lint-semantic-validation.ts` 用的是同一个函数）——「源页现在有没有指向 target 的
 * 同 subject wikilink」。这保证了两件事：
 *
 * 1. 复检说「修好了」与「下次 discovery 不会再报同一条」不可能给出相反结论；
 * 2. 验的是**问题本身没了**，而不是模型对着可能被截断的正文自由心证。
 *    与 2026-07-29 orphan 改用 `pageHasInboundLinks` 是同一套思路。
 *
 * 因此判定**不看本轮写入范围**：不管这次 Fix 有没有写、写在哪，都重读页面查现状。
 * 上一轮 Fix 已经补好、或用户手工编辑补好的链接，这一轮同样判 resolved——否则
 * 「链接已在、tool-loop 无事可做、零写入记 skipped」会让该 finding 永远留在 Health 列表。
 *
 * 纯函数：页面正文由调用方经 `readPage` 注入，不触 fs / DB。
 */
import type { EnrichedLintFinding, PostconditionFinding } from '@/lib/contracts';
import { hasSameSubjectLinkTo } from '../wiki/wikilinks';

export interface CrossrefRecheckInput {
  /** 本轮 worklist；非 missing-crossref 的条目被忽略（既不 resolved 也不 residual）。 */
  findings: EnrichedLintFinding[];
  /** 读取当前 subject 内某页正文；页面不存在返回 null。 */
  readPage: (slug: string) => string | null;
  subjectSlug: string;
  /** 把原始标题映射为 slug；未命中返回 undefined 以回落 normalizeSlug。 */
  resolveTitle?: (title: string) => string | undefined;
}

export interface CrossrefRecheckResult {
  /** 确定性判为已解决的 finding 稳定 ID。 */
  resolvedFindingIds: string[];
  /** 仍未解决的条目，描述里带上复检理由。 */
  residualFindings: PostconditionFinding[];
}

function residual(
  finding: EnrichedLintFinding,
  reason: string,
): PostconditionFinding {
  return {
    type: 'missing-crossref',
    severity: finding.severity,
    pageSlug: finding.pageSlug,
    description: `${finding.description} 复检结果：${reason}`,
  };
}

export function recheckCrossrefFindings(
  input: CrossrefRecheckInput,
): CrossrefRecheckResult {
  const resolvedFindingIds: string[] = [];
  const residualFindings: PostconditionFinding[] = [];

  for (const finding of input.findings) {
    if (finding.type !== 'missing-crossref') continue;

    // 缺 targetSlug 的旧 v1 快照无法确定性复核。保守判 residual（与「证据不足返回
    // residual」的既有纪律一致），不回退 LLM——实测历史快照里这类为 0 条。
    if (!finding.targetSlug) {
      residualFindings.push(residual(finding, '该条缺少 targetSlug，无法确定性复核。'));
      continue;
    }

    const content = input.readPage(finding.pageSlug);
    if (content === null) {
      residualFindings.push(residual(
        finding,
        `页面 \`${finding.pageSlug}\` 当前不存在，无法复核。`,
      ));
      continue;
    }

    if (hasSameSubjectLinkTo(
      content,
      finding.targetSlug,
      input.subjectSlug,
      input.resolveTitle,
    )) {
      resolvedFindingIds.push(finding.id);
      continue;
    }

    residualFindings.push(residual(
      finding,
      `页面正文中仍没有指向 \`${finding.targetSlug}\` 的同主题 wikilink。`,
    ));
  }

  return { resolvedFindingIds, residualFindings };
}
