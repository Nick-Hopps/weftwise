'use client';

import { createContext, useSyncExternalStore } from 'react';
import {
  CONTEXT_WIDTH_MAX,
  CONTEXT_WIDTH_MIN,
  CONTEXT_PANEL_WIDTH,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_DEFAULT,
} from '@/stores/ui-store';

export type WorkspaceMode = 'standard' | 'reading' | 'focus';

/** 仅由实际挂载的阅读页声明身份，避免导航过程中混用旧主题和新页面。 */
export interface ReaderLayout {
  subjectId?: string;
  slug: string;
  subjectSlug: string;
  comparing: boolean;
}
export const ReaderLayoutContext = createContext<(page: ReaderLayout | null) => void>(() => {});

interface LayoutInput {
  viewport: number;
  mode: WorkspaceMode;
  reading: boolean;
  comparing: boolean;
  aiDocked?: boolean;
  editing?: boolean;
  drawer: boolean;
  desktopCollapsed: boolean;
  desktopContextOpen: boolean | null;
  sidebarWidth: number;
  contextPanelWidth: number;
}

const MIN_CONTENT = 640;
export const AI_DOCK_WIDTH = 400;

export function resolveWorkspace(input: LayoutInput) {
  const { viewport, reading, comparing, desktopCollapsed, desktopContextOpen } = input;
  const desktop = viewport >= 1024;
  const mode = desktop && reading ? input.mode : 'standard';
  const canDockAi = viewport >= 1280 && !comparing && !input.editing && mode !== 'focus';
  const ai = canDockAi && !!input.aiDocked;
  const narrow = desktop && viewport < 1280;
  const sheet = narrow && reading && !comparing && mode === 'standard' && input.drawer;
  const docked =
    !ai &&
    desktop &&
    reading &&
    !comparing &&
    (mode === 'reading' || (mode === 'standard' && !narrow && (desktopContextOpen ?? viewport >= 1440)));

  // 缩窗只约束显示值。恢复窗口时原有宽度仍有效。
  const right = Math.min(
    CONTEXT_WIDTH_MAX,
    Math.max(
      CONTEXT_WIDTH_MIN,
      Number.isFinite(input.contextPanelWidth) ? input.contextPanelWidth : CONTEXT_PANEL_WIDTH,
    ),
  );
  const leftMax = desktop
    ? Math.min(SIDEBAR_WIDTH_MAX, viewport - MIN_CONTENT - (docked ? right : 0))
    : SIDEBAR_WIDTH_MAX;
  const left = Math.min(
    leftMax,
    Math.max(
      SIDEBAR_WIDTH_MIN,
      Number.isFinite(input.sidebarWidth) ? input.sidebarWidth : SIDEBAR_WIDTH_DEFAULT,
    ),
  );
  const navigation =
    desktop &&
    mode === 'standard' &&
    !desktopCollapsed &&
    !comparing &&
    (!ai || viewport - AI_DOCK_WIDTH - left >= 670);
  const rightMax =
    navigation && docked ? Math.min(CONTEXT_WIDTH_MAX, viewport - MIN_CONTENT - left) : CONTEXT_WIDTH_MAX;
  return { desktop, narrow, mode, ai, canDockAi, navigation, docked, sheet, left, leftMax, right, rightMax };
}

function subscribe(resize: () => void) {
  window.addEventListener('resize', resize);
  return () => window.removeEventListener('resize', resize);
}

export function useViewportWidth() {
  return useSyncExternalStore(
    subscribe,
    () => window.innerWidth,
    () => 0,
  );
}

/** 隐藏的 AI 仍保留对话子树，只让实际打开的浮层优先响应 Esc。 */
export function hasWorkspaceOverlay() {
  const overlays = document.querySelectorAll('[role="dialog"], [data-motion="popover"]:not([role="tooltip"])');
  return Array.from(overlays).some((element) => !element.closest('[hidden], [inert], [aria-hidden="true"]'));
}
