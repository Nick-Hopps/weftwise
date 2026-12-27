'use client';

import { useEffect, useState } from 'react';

/** 传入稳定的模块级加载函数。第一次打开才下载，失败可原地重试，关掉后忽略迟到的结果。 */
export function useOnDemandComponent<T>(enabled: boolean, load: () => Promise<T>) {
  const [Component, setComponent] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setFailed(false);
      return;
    }
    if (Component || failed) return;
    let active = true;
    load().then(
      (component) => { if (active) setComponent(() => component); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [enabled, load, Component, failed]);
  return { Component, failed, retry: () => setFailed(false) };
}
