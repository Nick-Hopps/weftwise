/**
 * 不带 `?s=`（或 `?s=` 无效）的 `/wiki/<slug>` 在 cookie 决定的 subject 里找不到页时，
 * 是否应改为渲染唯一拥有该 slug 的其他 subject 的页。
 *
 * - 返回该 subject id：恰有一个候选且调用方没有显式指定 subject。
 * - 返回 null：多个候选（如 `index` / `log` 元页面在每个 subject 都有）不猜；零候选走 404；
 *   `?s=` 显式指定了 subject 时即便唯一命中也不越权——用户明确要的是那个 subject 里的页。
 *
 * 语义：`/wiki/foo` 从「当前 subject 的 foo」变为「当前 subject 优先，否则唯一的 foo」。
 * cookie 只反映最后一次切换，历史里所有无 `?s=` 的 URL 在切换后都会失效；页面属于谁应由
 * 服务端事实决定，见 docs/specs/2026-09-03-page-declared-subject.md 决策 1。
 */
export function resolvePageSubjectFallback(input: {
  /** `?s=` 是否成功解析为一个存在的 subject。*/
  explicitSubject: boolean;
  /** 除当前 subject 外、拥有该 slug 的 subject id 列表。*/
  candidateSubjectIds: readonly string[];
}): string | null {
  if (input.explicitSubject) return null;
  if (input.candidateSubjectIds.length !== 1) return null;
  return input.candidateSubjectIds[0];
}
