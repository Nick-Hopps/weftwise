'use client';

import { usePointerDrag } from '@/hooks/use-pointer-drag';
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useUIStore, CONTEXT_PANEL_WIDTH, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_DEFAULT } from '@/stores/ui-store';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { Header } from './header';
import { Sidebar } from './sidebar';
import { ContextPanel } from './context-panel';
import { AskAiFloatingPanel } from './ask-ai-floating-panel';
import { useI18n } from '@/components/i18n-provider';

interface ShellProps {
  children: React.ReactNode;
}

export function Shell({ children }: ShellProps) {
  const { t } = useI18n();
  const pathname = usePathname();
  const isWikiRoute = pathname?.startsWith('/wiki/') ?? false;
  const {
    sidebarOpen,
    sidebarWidth,
    setSidebarWidth,
    toggleSidebar,
    contextPanelOpen,
    openAskAi,
  } =
    useUIStore();

  // Apply panel width only post-hydration to avoid SSR/client mismatch.
  const [hydrated, setHydrated] = useState(false);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => setHydrated(true), []);
  useEffect(() => {
    if (!hydrated) return;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [hydrated]);

  const [collapsed, setCollapsed] = useState(false);
  const [resizing, setResizing] = useState(false);
  const desktop = useMotionPresence(!collapsed);
  const startResize = usePointerDrag(!collapsed);
  const context = useMotionPresence(isWikiRoute && contextPanelOpen);
  const drawer = useDialogFocus(sidebarOpen);
  const drawerMotion = useMotionPresence(sidebarOpen);
  const width = hydrated ? sidebarWidth : SIDEBAR_WIDTH_DEFAULT;

  useEffect(() => {
    if (!sidebarOpen) return;
    const onResize = () => {
      if (window.innerWidth >= 1024 && useUIStore.getState().sidebarOpen) toggleSidebar();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [sidebarOpen, toggleSidebar]);

  const handleSidebarResizeStart = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      const actual = e.currentTarget.parentElement?.getBoundingClientRect().width;
      if (actual && actual < SIDEBAR_WIDTH_MIN) return;
      const startWidth = actual || useUIStore.getState().sidebarWidth;
      const startX = e.clientX;
      e.preventDefault();
      setSidebarWidth(startWidth);
      setResizing(true);
      startResize(e.pointerId, 'col-resize', (ev) => {
        setSidebarWidth(startWidth + ev.clientX - startX);
      }, () => setResizing(false));
    },
    [setSidebarWidth, startResize],
  );

  const handleMainDoubleClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (window.innerWidth < 1024) return;
    const target = event.target as Element | null;
    if (!target) return;
    if (target.closest(
      'a,button,input,textarea,select,label,summary,pre,code,p,span,strong,em,time,dt,dd,h1,h2,h3,h4,h5,h6,li,blockquote,table,td,th,[contenteditable="true"],[data-ask-ai-ignore]',
    )) return;
    window.getSelection()?.removeAllRanges();
    openAskAi({ x: event.clientX, y: event.clientY });
  }, [openAskAi]);

  return (
    <div data-resizing={resizing || undefined} data-workspace-ready={ready || undefined}
      className="flex h-dvh flex-col overflow-hidden bg-canvas">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-2 focus:z-command focus:rounded-md focus:bg-surface focus:p-3">{t('nav.skip')}</a>
      <Header collapsed={collapsed} sidebarWidth={width} onCollapse={() => setCollapsed((open) => !open)} />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {desktop.present && (
          <div {...desktop.props} data-motion="dock-left" id="desktop-navigation"
            className="relative hidden shrink-0 lg:flex" style={{ '--dock-width': width + 'px' } as React.CSSProperties}>
            <div className="flex h-full w-full justify-end overflow-hidden">
              <div className="h-full shrink-0" style={{ width }}><Sidebar /></div>
            </div>
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label={t('nav.resizeSidebar')}
              aria-valuenow={width}
              aria-valuemin={SIDEBAR_WIDTH_MIN}
              aria-valuemax={SIDEBAR_WIDTH_MAX}
              onPointerDown={handleSidebarResizeStart}
              onDoubleClick={() => useUIStore.getState().resetSidebarWidth()}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight') setSidebarWidth(width + 16);
                else if (event.key === 'ArrowLeft') setSidebarWidth(width - 16);
                else if (event.key === 'Home') setSidebarWidth(SIDEBAR_WIDTH_MIN);
                else if (event.key === 'End') setSidebarWidth(SIDEBAR_WIDTH_MAX);
                else return;
                event.preventDefault();
              }}
              className="absolute inset-y-0 -right-0.5 z-10 w-1.5 touch-none cursor-col-resize transition-colors hover:bg-accent/25 focus-visible:bg-accent active:bg-accent/50"
            />
          </div>
        )}

        {drawerMotion.present && (
          <div {...drawerMotion.props} data-motion="drawer-left" ref={drawer} role="dialog" aria-label={t('nav.wikiNavigation')} aria-modal="true"
            onKeyDown={(event) => { if (event.key === 'Escape') toggleSidebar(); }}
            className="fixed inset-0 z-sheet flex lg:hidden">
            <button type="button" className="absolute inset-0 bg-overlay/35 backdrop-blur-[2px]"
              onClick={toggleSidebar} aria-label={t('nav.closeSidebar')} tabIndex={-1} />
            <div data-motion-panel className="relative z-10 flex h-full w-[min(86vw,324px)] shadow-lg">
              <Sidebar onNavigate={toggleSidebar} />
            </div>
          </div>
        )}

        {/* Center */}
        <main
          id="main-content"
          tabIndex={-1}
          className="relative min-w-0 flex-1 overflow-y-auto overscroll-contain bg-surface outline-none"
          onDoubleClick={handleMainDoubleClick}
        >
          {children}
        </main>

        {/* Context Panel — desktop docked, fixed width */}
        {context.present && (
          <div {...context.props} data-motion="dock-right"
            className="hidden shrink-0 overflow-hidden lg:flex"
            style={{ '--dock-width': `min(${CONTEXT_PANEL_WIDTH}px, 32vw)` } as React.CSSProperties}>
            <div className="h-full w-[var(--dock-width)] shrink-0"><ContextPanel variant="docked" /></div>
          </div>
        )}
      </div>

      <AskAiFloatingPanel />
    </div>
  );
}
