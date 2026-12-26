'use client';

import { useCallback, useRef, useState } from 'react';

/**
 * 高频事件只提交变化的值。React 跳过相同值的渲染时，更新仍可能留在队列中。
 * 用最近派发的值比较，保证一次渲染前连续收到 A → B → A 时仍能回到 A。
 * 参数只表示新值，不接收基于旧值的更新函数。
 */
export function useDistinctState<T>(initial: T) {
  const [value, setValue] = useState(() => initial);
  const last = useRef(initial);
  const publish = useCallback((next: T) => {
    if (Object.is(last.current, next)) return;
    last.current = next;
    setValue(() => next);
  }, []);
  return [value, publish] as const;
}
