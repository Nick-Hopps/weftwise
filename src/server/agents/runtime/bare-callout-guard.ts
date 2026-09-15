import { findBareCalloutViolations, repairBareCallouts } from '@/server/wiki/bare-callout';
import type { AgentRunResult } from './agent-loop';

/**
 * enricher 产物的 callout 形状护栏。
 *
 * enricher skill 明写了 callout 是「一个 blockquote，首行 `> [!type] …`」，但实测会整页脱模：
 * `vector-spaces.md` 的 16 个 callout 全部写成了裸段落（同一个 ingest job 写的 `matrix.md`
 * 则 21/21 合规）。裸形态下渲染侧的 `visitCallouts` 拿不到 blockquote，`[!pitfall]` 一类标记
 * 直接以字面文本混在散文里；更糟的是 quiz 因此不切分——**答案不折叠、直接剧透，也没有判分
 * 按钮，该页永远产不出掌握度证据**。
 *
 * 与 `quiz-separator-guard.ts` 同构的「重写一次 → 回落确定性修复」。**必须排在它前面跑**：
 * 裸形态下 quiz 护栏的探测器只遍历 blockquote，什么都发现不了，对这一页完全是瞎的
 * （`docs/specs/2026-09-15-bare-callout-guard.md` 的 C2）。修好形状之后它才看得见。
 *
 * **合规产物必须原样返回**（连同 AgentRunResult 对象本体），护栏不得改动守约产物的任何字节。
 */
export async function reconcileBareCallouts(opts: {
  first: AgentRunResult;
  rerun: (extra: Record<string, unknown>) => Promise<AgentRunResult>;
  emit: (type: string, message: string, data?: Record<string, unknown>) => void;
  slug?: string;
}): Promise<AgentRunResult> {
  const { first, rerun, emit, slug } = opts;

  const firstContent = contentOf(first);
  // 无 content 的产物（结构异常）不是 callout 问题，交给既有的 path/schema 校验处理
  if (firstContent === null) return first;
  const firstViolations = findBareCalloutViolations(firstContent);
  if (firstViolations.length === 0) return first;

  const second = await rerun({ bareCalloutViolations: firstViolations });
  const secondContent = contentOf(second);
  if (secondContent === null) return second;
  if (findBareCalloutViolations(secondContent).length === 0) return second;

  const repair = repairBareCallouts(secondContent);
  emit(
    'ingest:warn',
    `Callouts missing blockquote markers in "${slug ?? '?'}" after retry — wrapped deterministically`,
    { slug: slug ?? null, repaired: repair.repaired },
  );
  return { ...second, output: withContent(second.output, repair.content) };
}

function contentOf(r: AgentRunResult): string | null {
  const c = (r.output as { content?: unknown } | undefined)?.content;
  return typeof c === 'string' ? c : null;
}

function withContent(output: unknown, content: string): unknown {
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    return { ...(output as Record<string, unknown>), content };
  }
  return { content };
}
