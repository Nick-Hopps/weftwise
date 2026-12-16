'use client';

import { useEffect, useState } from 'react';

/** 与 lg 布局断点一致，窄屏时正文保留主滚动区，来源在抽屉中独立滚动。 */
export function useMatchesMobile(): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1023.98px)');
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return matches;
}
