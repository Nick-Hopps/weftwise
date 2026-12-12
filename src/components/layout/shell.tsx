'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useUIStore, CONTEXT_PANEL_WIDTH, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_DEFAULT } from '@/stores/ui-store';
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
  useEffect(() => setHydrated(true), []);

  const [collapsed, setCollapsed] = useState(false);
  const drawer = useDialogFocus(sidebarOpen);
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
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = useUIStore.getState().sidebarWidth;

      const onMove = (ev: PointerEvent) => {
        const delta = ev.clientX - startX;
        setSidebarWidth(startWidth + delta);
      };

      const onUp = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };

      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    },
    [setSidebarWidth],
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
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-2 focus:z-command focus:rounded-md focus:bg-surface focus:p-3">{t('nav.skip')}</a>
      <Header collapsed={collapsed} sidebarWidth={width} onCollapse={() => setCollapsed((open) => !open)} />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {!collapsed && (
          <div id="desktop-navigation" className="relative hidden shrink-0 lg:flex" style={{ width }}>
            <Sidebar />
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

        {sidebarOpen && (
          <div ref={drawer} role="dialog" aria-label={t('nav.wikiNavigation')} aria-modal="true"
            onKeyDown={(event) => { if (event.key === 'Escape') toggleSidebar(); }}
            className="fixed inset-0 z-sheet flex lg:hidden">
            <button type="button" className="absolute inset-0 bg-overlay/35 backdrop-blur-[2px] motion-safe:animate-fade-in"
              onClick={toggleSidebar} aria-label={t('nav.closeSidebar')} tabIndex={-1} />
            <div className="relative z-10 flex h-full w-[min(86vw,324px)] shadow-lg motion-safe:animate-slide-left">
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
        {contextPanelOpen && isWikiRoute && (
          <div
            className="hidden shrink-0 overflow-hidden motion-safe:animate-slide-left lg:flex"
            style={{ width: CONTEXT_PANEL_WIDTH, maxWidth: '32vw' }}
          >
            <ContextPanel variant="docked" />
          </div>
        )}
      </div>

      <AskAiFloatingPanel />
    </div>
  );
}
