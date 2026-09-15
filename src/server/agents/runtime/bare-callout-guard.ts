import { findBareCalloutViolations, repairBareCallouts } from '@/server/wiki/bare-callout';
import { findQuizSeparatorViolations, repairQuizSeparator } from '@/server/wiki/quiz-separator';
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
  // 日志必须分岔：整页 callout 都在列表项/脚注里时一个字节都包不了，这时还说
  // `wrapped deterministically` 就是假证据——而 `skipped` 又不在那条 payload 里，
  // 真相要等 `finalizeCalloutShape` 才另报一条。
  if (repair.repaired.length === 0) {
    emit(
      'ingest:warn',
      `Callouts in "${slug ?? '?'}" cannot be auto-wrapped (inside list items or footnotes) — they will render as literal text`,
      { slug: slug ?? null, skipped: repair.skipped },
    );
    return second;
  }
  emit(
    'ingest:warn',
    `Callouts missing blockquote markers in "${slug ?? '?'}" after retry — wrapped deterministically`,
    { slug: slug ?? null, repaired: repair.repaired, skipped: repair.skipped },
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

/**
 * 护栏组的**确定性收口**：无论前面两道各自返回了什么，都对最终 content 再跑一遍
 * 「先形状、后分隔符」的确定性修复。零 token、幂等、合规内容逐字节不变（C4）。
 *
 * 为什么非有不可：两道护栏的 `rerun` 都是**从原始 input 重跑模型**，不携带上一道的
 * 确定性修复。于是存在这条真实路径——形状护栏确定性包好了引用块，分隔符护栏发现
 * 「有答案没分隔符」又去重跑，模型再次整页脱模返回裸页，而
 * `findQuizSeparatorViolations(裸页)` **等于 0**（它只遍历 blockquote，对裸页是瞎的），
 * 于是裸页被当作合规产物落库，**第一道的修复整个丢失**，日志里那条
 * `wrapped deterministically` 反而成了假证据。
 *
 * 换句话说：quiz 护栏对裸页的「盲」，在第一道是前置条件，在第二道就变成了静默放行条件。
 * 收口放在最后一步是最小且充分的堵法。见 `docs/specs/2026-09-15-bare-callout-guard.md` C5。
 */
export function finalizeCalloutShape(
  result: AgentRunResult,
  emit: (type: string, message: string, data?: Record<string, unknown>) => void,
  slug?: string,
): AgentRunResult {
  const content = contentOf(result);
  if (content === null) return result;

  const shape = repairBareCallouts(content);
  const separator = repairQuizSeparator(shape.content);
  const finalContent = separator.content;

  if (shape.skipped.length > 0) {
    // 列表项内的裸 callout 不做确定性修复（改写手法在列表上下文里结构上就是错的）。
    // 它们仍以字面文本渲染，必须报出来，否则就是静默放行。
    emit(
      'ingest:warn',
      `Callouts inside list items in "${slug ?? '?'}" cannot be auto-wrapped — they will render as literal text`,
      { slug: slug ?? null, skipped: shape.skipped },
    );
  }

  if (finalContent === content) return result;

  emit(
    'ingest:warn',
    `Callout shape still broken after guards in "${slug ?? '?'}" — repaired deterministically at the end of the guard chain`,
    {
      slug: slug ?? null,
      bareCallouts: shape.repaired,
      quizSeparators: separator.repaired,
      remainingBare: findBareCalloutViolations(finalContent),
      remainingSeparators: findQuizSeparatorViolations(finalContent),
    },
  );
  return { ...result, output: withContent(result.output, finalContent) };
}
