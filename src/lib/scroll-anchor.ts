/**
 * 锚点滞留补偿：让某个参照元素在一次会改变页面高度的更新前后，停在滚动视口的同一位置。
 *
 * 用在「卡片并入正文」上——那次更新分两步落地（卡片列表刷新把卡片删掉、RSC 刷新
 * 把并入内容插进正文），中间整篇正文的 DOM 节点被 React 换掉，浏览器的 scroll
 * anchoring 锚点随之失效，只补偿了其中一部分，实测阅读位置会跳走上千像素。
 */

/** 共享滚动条按下时通知操作容器，移动后以 CustomEvent.detail 传递本次实际滚动量，事件不冒泡。 */
export const SCROLLBAR_DRAG = 'weftwise:scrollbar-drag';

// 目录跟随也会派发 scroll。只忽略对应位置的一次通知，同帧手动滚动到别处仍应接管滑块。
const outlineTargets = new WeakMap<Element, number>();

export function followOutlineBy(panel: HTMLElement, delta: number) {
  const before = panel.scrollTop;
  panel.scrollTop = before + delta;
  // 浏览器会取整并限制到滚动范围，以实际值为准。
  const after = panel.scrollTop;
  if (after !== before) outlineTargets.set(panel, after);
}

export function consumeOutlineScroll(element: Element) {
  const top = outlineTargets.get(element);
  if (top === undefined) return false;
  outlineTargets.delete(element);
  return element.scrollTop === top;
}

/** 正文块按阅读顺序排列。用当前坐标找底边尚未越过阅读线的第一段。 */
export function firstBlockBelow(blocks: ArrayLike<HTMLElement>, line: number): HTMLElement | undefined {
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (blocks[mid].getBoundingClientRect().bottom <= line) lo = mid + 1;
    else hi = mid;
  }
  return blocks[lo];
}

/** 补偿后的 scrollTop：锚点位移多少，滚动位置就跟走多少（不越过顶端）。 */
export function computeScrollCorrection(
  recordedTop: number,
  currentTop: number,
  scrollTop: number,
): number {
  return Math.max(0, scrollTop + (currentTop - recordedTop));
}

/** 最近的可滚动祖先；没有则回落到文档滚动元素（阅读页两种布局的滚动容器不同）。 */
export function findScrollContainer(element: Element | null): Element | null {
  for (let node = element?.parentElement ?? null; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.scrollingElement;
}

/** 元素相对滚动容器视口顶端的位置（容器是文档滚动元素时即视口坐标）。 */
export function viewportTopWithin(container: Element, element: Element): number {
  const top = element.getBoundingClientRect().top;
  if (container === document.scrollingElement) return top;
  return top - container.getBoundingClientRect().top;
}

/**
 * 把 `element` 拉回记录时的视口位置。位移不足 1px 时不写 scrollTop——
 * 反复写入同一个值会打断用户自己的滚动。
 */
export function restoreViewportTop(container: Element, element: Element, recordedTop: number): void {
  const currentTop = viewportTopWithin(container, element);
  if (Math.abs(currentTop - recordedTop) < 1) return;
  const next = computeScrollCorrection(recordedTop, currentTop, container.scrollTop);
  // 全局 `html { scroll-behavior: smooth }` 会让补偿本身变成一次可见滑动；
  // 'instant' 是唯一能就地跳过该声明的取值（'auto' 表示"沿用 CSS"）。
  container.scrollTo({ top: next, behavior: 'instant' });
}
