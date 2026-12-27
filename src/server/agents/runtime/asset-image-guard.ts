import { restoreAssetImageLines } from '@/server/wiki/asset-image-lines';
import type { AgentRunResult } from './agent-loop';

/**
 * 步骤产物的图片行守卫：以该步骤的输入正文为基准，把产物里被改坏的图片行换回、
 * 把被删掉的图块插回。确定性、零 token，不重跑模型。
 *
 * 增量写作、增强或核查都可能损坏图片。实测 enricher 会把 `> ![图注](/api/assets/…)`
 * 写成裸的 `> [/api/assets/…]`——图已经生成并通过核查，页面上却不显示。
 *
 * **合规产物必须原样返回**（连同 AgentRunResult 对象本体）。设计稿见
 * `docs/specs/2026-12-02-asset-image-line-guard.md`。
 */
export function restoreAssetImages(opts: {
  result: AgentRunResult;
  /** 该步骤拿到的输入正文。 */
  baseline: string;
  /** 增量写作只修复同址残行，不补回已删除或替换的旧图。 */
  mode?: 'restore' | 'repair-only';
  emit: (type: string, message: string, data?: Record<string, unknown>) => void;
  slug?: string;
}): AgentRunResult {
  const { result, baseline, emit, slug } = opts;
  const output = result.output;
  const content = (output as { content?: unknown } | undefined)?.content;
  if (typeof content !== 'string') return result;

  const restored = restoreAssetImageLines(baseline, content, opts.mode);
  if (restored.keptDraft) {
    emit('ingest:warn', 'Cannot safely restore missing images. Kept the draft.', {
      slug: slug ?? null, keptDraft: true,
    });
    return { ...result, output: { ...(output as Record<string, unknown>), content: baseline } };
  }
  if (restored.repaired.length === 0 && restored.reinserted.length === 0) return result;

  emit(
    'ingest:warn',
    `Asset image line(s) altered in "${slug ?? '?'}" — restored deterministically (${restored.repaired.length} repaired, ${restored.reinserted.length} reinserted)`,
    { slug: slug ?? null, repaired: restored.repaired, reinserted: restored.reinserted },
  );
  return { ...result, output: { ...(output as Record<string, unknown>), content: restored.content } };
}
