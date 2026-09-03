import { GENERAL_SUBJECT_SLUG } from '@/stores/ui-store';

interface SubjectLike {
  id: string;
  slug: string;
}

export interface DecideBootstrapSubjectInput {
  /** 服务端返回的 subject 列表；为空表示尚未加载，不做任何决定。*/
  subjects: readonly SubjectLike[];
  /** store 里当前（持久化的）选择。*/
  current: { id: string | null; slug: string };
  /** 已提交的 URL 上的 `?s=`；无则为 null。*/
  urlSlug: string | null;
  /**
   * 上一次「已经处理过」的 `?s=` 值。`undefined` 表示首次运行。
   * 只有 URL 参数相对上一次真正变化时才把它当作深链接覆盖；
   * 否则 store 因切换 subject 而变化时，导航尚未提交、URL 仍是旧值，
   * 用过期的 `?s=` 会把刚切过去的 store 改回来（目录与正文分叉的根因）。
   */
  lastAppliedUrlSlug: string | null | undefined;
}

/**
 * 决定 store 应当对齐到哪个 subject；返回 null 表示无需变更。
 *
 * 优先级：
 *   1. `?s=` 深链接（仅当该参数相对上次处理时发生了变化，且能在列表中找到）
 *   2. 持久化选择（仍存在于服务端）
 *   3. general → 列表第一个
 */
export function decideBootstrapSubject(
  input: DecideBootstrapSubjectInput,
): SubjectLike | null {
  const { subjects, current, urlSlug, lastAppliedUrlSlug } = input;
  if (subjects.length === 0) return null;

  const urlChanged = lastAppliedUrlSlug === undefined || urlSlug !== lastAppliedUrlSlug;
  const override =
    urlChanged && urlSlug ? subjects.find((s) => s.slug === urlSlug) ?? null : null;

  const persistedMatch = current.id
    ? subjects.find((s) => s.id === current.id) ?? null
    : null;

  const target =
    override ??
    persistedMatch ??
    subjects.find((s) => s.slug === GENERAL_SUBJECT_SLUG) ??
    subjects[0];

  if (target.id === current.id && target.slug === current.slug) return null;
  return { id: target.id, slug: target.slug };
}

/**
 * 本轮之后应记为「已消费」的 `?s=` 值，供下一轮 `lastAppliedUrlSlug` 使用。
 *
 * 只有 `?s=` 为空或确实命中列表时才记账；未命中时保持上次值——否则 subjects
 * 缓存过期窗口内深链接进入一个刚建的 subject，首次找不到就被记账，列表补齐后
 * `urlChanged` 恒为 false，store 永远追不上正文。未命中时不记账不会造成循环：
 * 找不到时 override 始终为 null，属幂等 no-op。
 */
export function consumedUrlSlug(
  subjects: readonly SubjectLike[],
  urlSlug: string | null,
  prev: string | null | undefined,
): string | null | undefined {
  if (urlSlug === null) return null;
  if (subjects.some((s) => s.slug === urlSlug)) return urlSlug;
  return prev;
}
