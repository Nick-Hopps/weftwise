'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { applyDarkMode, applyReducedMotion, SYSTEM_DARK } from '@/lib/device-appearance';
import { useUIStore } from '@/stores/ui-store';
import { apiFetch } from '@/lib/api-fetch';
import { consumedUrlSlug, decideBootstrapSubject } from '@/lib/subject-bootstrap';
import type { SubjectListEntry } from '@/lib/contracts';
import { GlobalJobTracker } from '@/components/shared/global-job-tracker';
import { ScrollbarAutohide } from '@/components/shared/scrollbar-autohide';
import { CommandPalette } from '@/components/search/command-palette';
import { ReadingDockProvider } from '@/components/layout/reading-dock';
import { ContextPanelSheet } from '@/components/layout/context-panel-sheet';
import { ShortcutsDialog } from '@/components/layout/shortcuts-dialog';
import { SettingsEntry } from '@/components/layout/settings-entry';
import { SubjectDialog } from '@/components/subjects/subject-dialog';
import { I18nProvider } from '@/components/i18n-provider';
import type { Locale } from '@/lib/i18n/config';

// 此组件只引入可选的字体样式，位于工作区错误边界外。分包失败时沿用 CSS 字体栈。
export const WenkaiFont = dynamic(() =>
  import('./wenkai-font').catch(() => ({ default: () => null })),
);

// Create QueryClient inside component to avoid cross-request sharing in SSR.
function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60 * 1000,
        retry: 1,
      },
    },
  });
}

export function DeviceAppearance() {
  const mode = useUIStore((s) => s.themeMode);
  const reduced = useUIStore((s) => s.reduceMotion);
  useEffect(() => { applyReducedMotion(reduced); }, [reduced]);
  useEffect(() => {
    const media = window.matchMedia?.(SYSTEM_DARK);
    const sync = () => {
      const store = useUIStore.getState();
      const darkMode = store.themeMode === 'system' ? !!media?.matches : store.themeMode === 'dark';
      applyDarkMode(darkMode);
      if (store.darkMode !== darkMode) useUIStore.setState({ darkMode });
    };
    sync();
    if (mode !== 'system') return;
    media?.addEventListener?.('change', sync);
    return () => media?.removeEventListener?.('change', sync);
  }, [mode]);
  return null;
}

async function fetchSubjects(): Promise<SubjectListEntry[]> {
  const res = await apiFetch('/api/subjects');
  if (!res.ok) return [];
  return res.json();
}

/**
 * Reconcile the persisted subject with the server's truth on boot and on
 * cross-subject deep links.
 *
 * - Persists the `subjects` query under the same key SubjectSwitcher uses, so
 *   the dropdown opens with no spinner.
 * - If the persisted `currentSubjectId` is missing on the server (deleted
 *   elsewhere), fall back to "general"; otherwise leave the persisted choice
 *   untouched.
 * - `?s=<slug>` on the *committed* URL wins over the persisted choice, but only
 *   when that param actually changed since we last handled it. Re-running on a
 *   store change while a navigation is still in flight must not read the stale
 *   `?s=` of the page being left and flip the store back — that split the
 *   sidebar from the content on every subject switch. Decision logic lives in
 *   `decideBootstrapSubject` so it can be unit-tested.
 * - Always rewrites the store with a canonical `{id, slug}` so the cookie
 *   used by server middleware stays in sync.
 */
export function SubjectsBootstrap() {
  const setCurrentSubject = useUIStore((s) => s.setCurrentSubject);
  const currentSubjectId = useUIStore((s) => s.currentSubjectId);
  const currentSubjectSlug = useUIStore((s) => s.currentSubjectSlug);
  // Committed router state: it only changes once the navigation has landed.
  // When this effect re-runs because the store changed mid-navigation, the
  // value here is still the previous page's — but it equals the value we
  // already handled, so the comparison below identifies it as stale instead
  // of misreading it as a fresh deep link (which window.location invited).
  const urlSlug = useSearchParams().get('s');
  const lastAppliedUrlSlug = useRef<string | null | undefined>(undefined);

  const { data: subjects } = useQuery({
    queryKey: ['subjects'],
    queryFn: fetchSubjects,
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!subjects || subjects.length === 0) return;

    const target = decideBootstrapSubject({
      subjects,
      current: { id: currentSubjectId, slug: currentSubjectSlug },
      urlSlug,
      lastAppliedUrlSlug: lastAppliedUrlSlug.current,
    });
    lastAppliedUrlSlug.current = consumedUrlSlug(subjects, urlSlug, lastAppliedUrlSlug.current);

    // null = no-op; skipping it avoids churning the cookie (and downstream
    // listeners) on every render that subscribes to the same subject.
    if (target) setCurrentSubject(target);
  }, [subjects, urlSlug, currentSubjectId, currentSubjectSlug, setCurrentSubject]);

  return null;
}

export function Providers({ children, initialLocale }: { children: React.ReactNode; initialLocale: Locale }) {
  const [queryClient] = useState(makeQueryClient);

  return (
    <I18nProvider initialLocale={initialLocale}>
      <QueryClientProvider client={queryClient}>
        <DeviceAppearance />
        <ScrollbarAutohide />
        {/* useSearchParams 需要 Suspense 边界；该组件不渲染 UI，fallback 为空即可。*/}
        <Suspense fallback={null}>
          <SubjectsBootstrap />
        </Suspense>
        <GlobalJobTracker>
          <ReadingDockProvider>
            {children}
            <ContextPanelSheet />
          </ReadingDockProvider>
          <CommandPalette />
          <SettingsEntry />
          <SubjectDialog />
          <ShortcutsDialog />
        </GlobalJobTracker>
      </QueryClientProvider>
    </I18nProvider>
  );
}
