/** 站内跳转开始时地址栏还没改变，旧视图应立即停止延迟写入。 */
export const NAVIGATION_START = 'wiki:navigation-start';
export const BEFORE_WORKSPACE_REFRESH = 'wiki:before-workspace-refresh';

/** 允许当前工作台先同步纯客户端筛选地址，再刷新服务端组件。 */
export function refreshWorkspace(router: { refresh(): void }) {
  window.dispatchEvent(new Event(BEFORE_WORKSPACE_REFRESH));
  router.refresh();
}
