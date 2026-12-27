import { NAVIGATION_START } from './lib/workspace-navigation';

/** 只在本页通知视图，不采集跳转地址。历史回退由浏览器的 popstate 处理。 */
export function onRouterTransitionStart(_url: string, type: 'push' | 'replace' | 'traverse') {
  if (type !== 'traverse') window.dispatchEvent(new Event(NAVIGATION_START));
}
