'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { matchShortcut } from '@/lib/workspace-shortcuts';
import { useUIStore } from '@/stores/ui-store';
import { hasWorkspaceOverlay, type WorkspaceMode } from './workspace-layout';

interface Options {
  desktop: boolean;
  article: boolean;
  comparing: boolean;
  mode: WorkspaceMode;
  setMode: (value: WorkspaceMode) => void;
  toggleNavigation: () => void;
  toggleContext: () => void;
}

/** 按钮拥有主题切换的焦点与编辑前阅读位置。快捷键沿用同一入口，忽略退场中的副本。 */
function visibleControl(selector: string) {
  return [...document.querySelectorAll<HTMLElement>(selector)].find(
    (item) => !item.closest('[hidden],[inert],[aria-hidden="true"]'),
  );
}

export function useWorkspaceShortcuts(options: Options) {
  const { apple } = useShortcuts();
  const router = useRouter();
  const { desktop, article, comparing, mode, setMode, toggleNavigation, toggleContext } = options;
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      const id = matchShortcut(event, apple);
      if (!id || id === 'save' || hasWorkspaceOverlay()) return;
      const ui = useUIStore.getState();
      switch (id) {
        case 'escape':
          if (mode === 'standard' || comparing) return;
          setMode('standard');
          break;
        case 'shortcuts':
          ui.setShortcutsDialogOpen(true);
          break;
        case 'settings':
          ui.openSettingsDialog();
          break;
        case 'search':
          ui.toggleCommandPalette();
          break;
        case 'ingest':
          router.push('/ingest');
          break;
        case 'ask':
          ui.openAskAi();
          break;
        case 'navigation':
          if (comparing) return;
          if (desktop) toggleNavigation();
          else ui.toggleSidebar();
          break;
        case 'focus':
          if (!desktop || !article || comparing) return;
          setMode(mode === 'focus' ? 'standard' : 'focus');
          break;
        case 'context':
          if (!article || comparing) return;
          toggleContext();
          break;
        case 'subject':
        case 'edit': {
          if (id === 'edit' && !article) return;
          const trigger = visibleControl(id === 'subject' ? '[data-subject-switcher]' : '[data-article-edit]');
          if (!trigger) return;
          trigger.focus({ preventScroll: true });
          trigger.click();
          break;
        }
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [apple, router, desktop, article, comparing, mode, setMode, toggleNavigation, toggleContext]);
}
