export type ThemeMode = 'light' | 'dark' | 'system';

export const SYSTEM_DARK = '(prefers-color-scheme: dark)';
export const SYSTEM_REDUCE = '(prefers-reduced-motion: reduce)';
const MOTION_CHANGE = 'weftwise:motion-change';

export function resolveDarkMode(mode: ThemeMode) {
  return (
    mode === 'dark' ||
    (mode === 'system' && typeof window !== 'undefined' && !!window.matchMedia?.(SYSTEM_DARK)?.matches)
  );
}

export function applyDarkMode(dark: boolean) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.dataset.colorMode = dark ? 'dark' : 'light';
}

export function applyReducedMotion(reduce: boolean) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (root.hasAttribute('data-reduce-motion') === reduce) return;
  root.toggleAttribute('data-reduce-motion', reduce);
  window.dispatchEvent(new Event(MOTION_CHANGE));
}

export function prefersReducedMotion(media?: MediaQueryList) {
  return (
    typeof window !== 'undefined' &&
    (document.documentElement.hasAttribute('data-reduce-motion') ||
      !!(media ?? window.matchMedia?.(SYSTEM_REDUCE))?.matches)
  );
}

export function watchMotionChange(fn: () => void, media = window.matchMedia?.(SYSTEM_REDUCE)) {
  window.addEventListener(MOTION_CHANGE, fn);
  media?.addEventListener?.('change', fn);
  return () => {
    window.removeEventListener(MOTION_CHANGE, fn);
    media?.removeEventListener?.('change', fn);
  };
}

/** 在 React 接管前应用设备偏好。旧版仅有 darkMode，跟随系统时忽略上一次计算值。 */
export const APPEARANCE_BOOTSTRAP = `(function(){
  var root=document.documentElement, state={};
  try{state=JSON.parse(localStorage.getItem('ui-store')).state||{}}catch(e){}
  var dark=state.themeMode==='system' ? !!(window.matchMedia&&matchMedia('${SYSTEM_DARK}').matches)
    : state.themeMode==='dark'||(!state.themeMode&&state.darkMode===true);
  root.classList.toggle('dark',dark);
  root.setAttribute('data-color-mode',dark?'dark':'light');
  root.toggleAttribute('data-reduce-motion',state.reduceMotion===true);
})()`;
