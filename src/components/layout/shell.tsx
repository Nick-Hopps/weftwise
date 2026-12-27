'use client';

import { useCallback, useEffect, useLayoutEffect, useState, type CSSProperties } from 'react';
import { useWorkspaceShortcuts } from './use-workspace-shortcuts';
import { usePathname } from 'next/navigation';
import {
  useUIStore,
  CONTEXT_PANEL_WIDTH,
  CONTEXT_WIDTH_MIN,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_DEFAULT,
} from '@/stores/ui-store';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useMobileViewport } from '@/hooks/use-mobile-viewport';
import { wikiSlugFromPath } from '@/lib/route-params';
import { useSubjectDirectory } from '@/components/subjects/use-subject-directory';
import { useI18n } from '@/components/i18n-provider';
import { Header } from './header';
import { MobileSidebar, Sidebar, useSidebarSections } from './sidebar';
import { ContextPanel } from './context-panel';
import { ContextDrawer } from './context-panel-sheet';
import { AskAiFloatingPanel } from './ask-ai-floating-panel';
import { PanelResizer } from './panel-resizer';
import {
  AI_DOCK_WIDTH,
  resolveWorkspace,
  ReaderLayoutContext,
  type ReaderLayout,
  useViewportWidth,
  type WorkspaceMode,
} from './workspace-layout';

export function Shell({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const pathname = usePathname();
  const reading = pathname.startsWith('/wiki/') && !pathname.startsWith('/wiki/edit/');
  // 流式首屏里正文可能已经到达，但还没参与排版。提前取用相关字体，减少长文二次排版。
  useLayoutEffect(() => {
    if (!reading || window.innerWidth >= 1024 || !document.fonts?.load) return;
    const article = document.querySelector('.wiki-article');
    if (!article?.querySelector('.katex')) return;
    if (article.querySelector('.katex .mrel, .katex .mbin')) {
      void document.fonts.load('16px KaTeX_Main').catch(() => undefined);
    }
    if (article.querySelector('.katex .mathnormal')) {
      void document.fonts.load('italic 16px KaTeX_Math').catch(() => undefined);
    }
  }, [reading, pathname]);
  const viewport = useViewportWidth();
  useMobileViewport(viewport > 0 && viewport < 1024);
  const { name: subjectName } = useSubjectDirectory();
  const sidebarState = useSidebarSections();
  const currentSubjectId = useUIStore((s) => s.currentSubjectId);
  const currentSubjectSlug = useUIStore((s) => s.currentSubjectSlug);
  const sidebarOpen = useUIStore((s) => s.sidebarOpen);
  const sidebarWidth = useUIStore((s) => s.sidebarWidth);
  const setSidebarWidth = useUIStore((s) => s.setSidebarWidth);
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);
  const openAskAi = useUIStore((s) => s.openAskAi);
  const askAiOpen = useUIStore((s) => s.askAiOpen);
  const askAiDocked = useUIStore((s) => s.askAiDocked);
  const minimizeAskAi = useUIStore((s) => s.minimizeAskAi);
  const desktopCollapsed = useUIStore((s) => s.desktopCollapsed);
  const desktopContextOpen = useUIStore((s) => s.desktopContextOpen);
  const contextPanelWidth = useUIStore((s) => s.contextPanelWidth);
  const contextPanelOpen = useUIStore((s) => s.contextPanelOpen);
  const setDesktopCollapsed = useUIStore((s) => s.setDesktopCollapsed);
  const setDesktopContextOpen = useUIStore((s) => s.setDesktopContextOpen);
  const setContextPanelWidth = useUIStore((s) => s.setContextPanelWidth);
  const closeContextPanel = useUIStore((s) => s.closeContextPanel);
  const toggleContextPanel = useUIStore((s) => s.toggleContextPanel);
  const [mode, setMode] = useState<WorkspaceMode>('standard');
  const [reader, setReader] = useState<ReaderLayout | null>(null);
  const comparing = !!reader?.comparing;
  // 切主题时 store 和路由可能先后到达。退出动画期间同样不能查询错误的页面。
  const sameSubject = reader?.subjectSlug === currentSubjectSlug &&
    (reader.subjectId === undefined || reader.subjectId === currentSubjectId);
  const readerReady = reading && !!currentSubjectId && sameSubject && reader.slug === wikiSlugFromPath(pathname);
  // 同主题切页只保留停靠外壳和 portal 槽。新文章声明身份前不挂载按页查询。
  const [panelSubject, setPanelSubject] = useState<string | null>(null);
  const keepPanel = reading && !!currentSubjectId && panelSubject === currentSubjectId &&
    (!reader || sameSubject);
  useLayoutEffect(() => {
    if (readerReady) setPanelSubject(currentSubjectId);
    else if (!keepPanel) setPanelSubject(null);
  }, [readerReady, currentSubjectId, keepPanel]);
  const [activeTab, setActiveTab] = useState('outline');
  const editing = pathname.startsWith('/wiki/edit/');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [temporaryWidth, setTemporaryWidth] = useState<number>();
  const [resizing, setResizing] = useState(false);
  const [ready, setReady] = useState(false);
  const layout = resolveWorkspace({
    viewport,
    reading,
    comparing,
    editing,
    aiDocked: askAiOpen && askAiDocked,
    mode,
    drawer: drawerOpen,
    desktopCollapsed,
    desktopContextOpen,
    sidebarWidth,
    contextPanelWidth: mode === 'reading' ? temporaryWidth ?? contextPanelWidth : contextPanelWidth,
  });
  const hideDock = editing || mode === 'focus';
  useLayoutEffect(() => {
    // 进入模式时让出停靠区。模式内主动恢复应保留原会话并改用悬浮面板。
    const ai = useUIStore.getState();
    if (hideDock && ai.askAiOpen && ai.askAiDocked) ai.minimizeAskAi();
  }, [hideDock]);
  useLayoutEffect(() => {
    if (mode === 'standard') setTemporaryWidth(undefined);
  }, [mode]);
  useLayoutEffect(() => setActiveTab('outline'), [currentSubjectId]);
  const desktop = useMotionPresence(layout.navigation);
  const context = useMotionPresence(layout.docked);
  const drawer = useDialogFocus(sidebarOpen, true, toggleSidebar);
  const drawerMotion = useMotionPresence(sidebarOpen);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useLayoutEffect(() => {
    if (!layout.desktop || !reading) setMode('standard');
    if (!layout.narrow || !reading || !readerReady || comparing || mode !== 'standard') setDrawerOpen(false);
    if ((layout.desktop || !reading) && contextPanelOpen) closeContextPanel();
  }, [layout.desktop, layout.narrow, reading, readerReady, comparing, mode, contextPanelOpen, closeContextPanel]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onResize = () => {
      if (window.innerWidth >= 1024 && useUIStore.getState().sidebarOpen) toggleSidebar();
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [sidebarOpen, toggleSidebar]);

  const toggleNavigation = () => {
    if (layout.ai && !layout.navigation) minimizeAskAi();
    setMode('standard');
    setDesktopCollapsed(layout.navigation);
  };

  const toggleContext = () => {
    if (layout.ai) {
      minimizeAskAi();
      if (mode === 'standard' && !(desktopContextOpen ?? viewport >= 1440)) setDesktopContextOpen(true);
      return;
    }
    if (!layout.desktop) toggleContextPanel();
    else if (mode !== 'standard') setMode(mode === 'reading' ? 'focus' : 'reading');
    else if (layout.narrow) setDrawerOpen(!drawerOpen);
    else setDesktopContextOpen(!layout.docked);
  };

  useWorkspaceShortcuts({
    desktop: layout.desktop,
    article: readerReady && reading,
    comparing,
    mode,
    setMode,
    toggleNavigation,
    toggleContext,
  });

  const handleMainDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (window.innerWidth < 1024) return;
      const target = event.target as Element | null;
      if (!target) return;
      if (
        target.closest(
          'a,button,input,textarea,select,label,summary,pre,code,p,span,strong,em,time,dt,dd,h1,h2,h3,h4,h5,h6,li,blockquote,table,td,th,[contenteditable="true"],[data-ask-ai-ignore]',
        )
      )
        return;
      window.getSelection()?.removeAllRanges();
      openAskAi({ x: event.clientX, y: event.clientY });
    },
    [openAskAi],
  );

  return (
    <div
      data-resizing={resizing || undefined}
      data-workspace-ready={ready || undefined}
      data-workspace-mode={layout.mode}
      data-ai-docked={layout.ai || undefined}
      data-context-docked={layout.docked || undefined}
      data-comparing={comparing || undefined}
      className="flex h-dvh overflow-hidden bg-canvas"
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-2 focus:z-command focus:rounded-md focus:bg-surface focus:p-3"
      >
        {t('nav.skip')}
      </a>
      {desktop.present && (
        <div
          {...desktop.props}
          data-motion="dock-left"
          id="desktop-navigation"
          className="relative hidden shrink-0 lg:flex"
          style={{ '--dock-width': layout.left + 'px' } as CSSProperties}
        >
          <div className="flex h-full w-full justify-end overflow-hidden">
            <div className="h-full shrink-0" style={{ width: layout.left }}>
              <Sidebar active={layout.navigation} state={sidebarState} />
            </div>
          </div>
          <PanelResizer
            side="left"
            active={layout.navigation}
            label={t('nav.resizeSidebar')}
            width={layout.left}
            min={SIDEBAR_WIDTH_MIN}
            max={layout.leftMax}
            defaultWidth={SIDEBAR_WIDTH_DEFAULT}
            onChange={setSidebarWidth}
            onDrag={setResizing}
          />
        </div>
      )}
      {drawerMotion.present && (
        <div
          {...drawerMotion.props}
          data-motion="drawer-left"
          ref={drawer}
          role="dialog"
          aria-label={t('nav.wikiNavigation')}
          aria-modal="true"
          className="fixed inset-0 z-sheet flex lg:hidden"
        >
          <button
            type="button"
            className="absolute inset-0 bg-overlay/35 backdrop-blur-[2px]"
            onClick={toggleSidebar}
            aria-label={t('nav.closeSidebar')}
            tabIndex={-1}
          />
          <div data-motion-panel className="relative z-10 flex h-full w-[min(86vw,324px)] shadow-lg">
            <MobileSidebar onNavigate={toggleSidebar} />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <Header
          navigation={layout.navigation}
          desktop={layout.desktop}
          comparing={comparing}
          mode={layout.mode}
          onModeChange={setMode}
          onCollapse={toggleNavigation}
          contextOpen={layout.desktop ? layout.docked || layout.sheet : contextPanelOpen}
          onToggleContext={toggleContext}
        />
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <main
            id="main-content"
            tabIndex={-1}
            className="relative min-w-0 flex-1 overflow-y-auto overscroll-contain bg-surface outline-none"
            onDoubleClick={handleMainDoubleClick}
          >
            <ReaderLayoutContext.Provider value={setReader}>{children}</ReaderLayoutContext.Provider>
          </main>
          {layout.ai && <div aria-hidden className="shrink-0" style={{ width: AI_DOCK_WIDTH }} />}
          {!layout.ai && context.present && (
            <div
              {...context.props}
              data-motion="dock-right"
              className="relative hidden shrink-0 lg:flex"
              style={{ '--dock-width': layout.right + 'px' } as CSSProperties}
            >
              <div className="h-full w-full overflow-hidden">
                <div className="h-full" style={{ width: layout.right }}>
                  {(readerReady || keepPanel) && (
                    <ContextPanel key={currentSubjectId} pageReady={readerReady} onClose={toggleContext} activeTab={activeTab} onTabChange={setActiveTab} />
                  )}
                </div>
              </div>
              <PanelResizer
                side="right"
                active={layout.docked}
                label={t('nav.resizeContext')}
                width={layout.right}
                min={CONTEXT_WIDTH_MIN}
                max={layout.rightMax}
                defaultWidth={CONTEXT_PANEL_WIDTH}
                onChange={mode === 'reading' ? setTemporaryWidth : setContextPanelWidth}
                onDrag={setResizing}
              />
            </div>
          )}
        </div>
      </div>
      <ContextDrawer active={layout.sheet && readerReady} close={() => setDrawerOpen(false)} />
      <AskAiFloatingPanel
        subjectName={subjectName}
        covered={layout.sheet && readerReady}
        canDock={layout.canDockAi}
        docked={layout.ai}
        pageAvailable={!reading || readerReady}
      />
    </div>
  );
}
