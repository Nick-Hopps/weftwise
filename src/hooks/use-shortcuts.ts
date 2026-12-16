'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { shortcut, type ShortcutId } from '@/lib/workspace-shortcuts';

function platform() {
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
}
function subscribe() {
  return () => {};
}

/** 服务端与水合首帧相同，挂载后统一切换平台符号与无障碍按键名。 */
export function useShortcuts() {
  const apple = useSyncExternalStore(subscribe, platform, () => false);
  const key = useCallback((id: ShortcutId) => shortcut(id, apple), [apple]);
  return { apple, key };
}
