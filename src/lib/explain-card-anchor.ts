import type { PersistedMarkdownBlockAnchor } from './contracts';

/**
 * 深入解释卡片的前端锚定（P2）：把卡片锚点解析到当前渲染正文的某个顶层块
 * （`data-md-block-start` 的 offset），决定卡片渲染在哪个块下方。
 *
 * 三级判定（服务端 resolveMarkdownBlockAnchor 的宽松镜像，只定位不改写）：
 * ① offset 精确命中现有块边界；② anchor.markdown 在正文中唯一出现 → 重定位到
 * 覆盖块；③ 找不到或歧义 → null（调用方降级为「未锚定」区，spec C2 不静默丢失）。
 */
export interface BlockRange {
  start: number;
  end: number;
}

export function resolveCardBlockStart(
  body: string,
  blocks: readonly BlockRange[],
  anchor: PersistedMarkdownBlockAnchor,
): number | null {
  if (blocks.some((b) => b.start === anchor.start && b.end === anchor.end)) {
    return anchor.start;
  }

  const first = body.indexOf(anchor.markdown);
  if (first === -1) return null;
  if (body.indexOf(anchor.markdown, first + 1) !== -1) return null; // 歧义不猜

  const covering = blocks.find((b) => b.start <= first && first < b.end);
  return covering ? covering.start : null;
}
