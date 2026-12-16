'use client';

import { useLayoutEffect, useState, type TransitionEvent } from 'react';

import { prefersReducedMotion, SYSTEM_REDUCE, watchMotionChange } from '@/lib/device-appearance';

/**
 * 只为退场保留最后一次已打开的内容。传布尔开关，或由 state 持有的弹窗数据。
 * 焦点、请求、快捷键等仍跟随真实开关。CSS 反向过渡能从当前位置重新展开。
 */
export function useMotionPresence<T>(value: T | null | undefined | false) {
  const [held, setHeld] = useState<T | null>(() => value || null);

  useLayoutEffect(() => {
    if (value) {
      if (value !== held) setHeld(() => value);
      return;
    }
    if (!held) return;
    const media = window.matchMedia?.(SYSTEM_REDUCE);
    if (!media || prefersReducedMotion(media) || !window.TransitionEvent) {
      setHeld(null);
      return;
    }
    const finish = () => setHeld(null);
    // 过渡尚未开始便关闭、切到后台或外部样式取消过渡时可能没有 transitionend。
    const timer = window.setTimeout(finish, 260);
    const stop = watchMotionChange(finish, media);
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [value, held]);

  const leaving = !value;
  const props = {
    'data-motion-state': leaving ? 'closing' : 'open',
    'aria-hidden': leaving || undefined,
    inert: leaving || undefined,
    onTransitionEnd: (event: TransitionEvent<HTMLElement>) => {
      if (leaving && event.target === event.currentTarget && event.propertyName === 'opacity') {
        setHeld(null);
      }
    },
  };
  return { present: value || held, props };
}

export type MotionProps = ReturnType<typeof useMotionPresence>['props'];

/** 关后再开时重建表单，即使前一轮退场仍在继续，草稿和二次确认也不跨轮复用。 */
export function useDialogSession(open: boolean) {
  const [session, setSession] = useState({ open, id: 0 });
  if (session.open !== open) setSession({ open, id: session.id + Number(open) });
  return session.id;
}
