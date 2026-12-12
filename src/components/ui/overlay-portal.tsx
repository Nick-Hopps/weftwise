'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDialogSession, useMotionPresence, type MotionProps } from '@/hooks/use-motion-presence';

const OverlayMotion = createContext<MotionProps | undefined>(undefined);

export function useOverlayMotion() {
  return useContext(OverlayMotion);
}

/**
 * 全屏遮罩的挂载出口：把 children portal 到 `document.body`。
 *
 * 弹窗写在页面组件的 JSX 里最自然，但 `position: fixed` 的遮罩会被祖先的排版影响：
 * - `WorkspacePage` 的 `space-y-*`（`> * + * { margin-top }`）也落在 out-of-flow 子元素上，
 *   `inset-0` 的遮罩因此整体下移一个间距，盖不住页头（2026-09-11 实测 y=28/视口 704）；
 * - 祖先带 `transform` / `filter` 时更会直接劫持 fixed 的包含块（`job-detail-dialog` 当年
 *   被右下角小面板钉住就是这条）。
 *
 * 挂到 body 一次性免疫这类祖先影响。弹窗组件本身保持纯展示（不含 portal），
 * 才能继续用 `renderToStaticMarkup` 做 SSR 渲染断言。
 */
export function OverlayPortal({ children }: { children: ReactNode }) {
  // SSR 阶段没有 document；弹窗本就只在交互后出现，挂载后再 portal 不损体验。
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // 条件放在 Portal 内部，关闭时短暂保留最后一次渲染的表单和遮罩。
  const { present, props } = useMotionPresence(children);
  const session = useDialogSession(!!children);
  if (!mounted || !present) return null;
  return createPortal(<OverlayMotion.Provider key={session} value={props}>{present}</OverlayMotion.Provider>, document.body);
}
