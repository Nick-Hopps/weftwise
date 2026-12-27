'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { X } from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useDialogSession, useMotionPresence, type MotionProps } from '@/hooks/use-motion-presence';
import { useDialogFocus, type DialogFocusSession } from '@/hooks/use-dialog-focus';
import { useApiFetch } from '@/lib/api-fetch';
import { requestSettings, settingsKey } from '@/lib/workspace-settings';
import { useUIStore } from '@/stores/ui-store';
import { IconButton } from '@/components/ui/icon-button';
import { Button } from '@/components/ui/button';
import { type AppSettingsPatch, type WorkspaceSettings, ModelDiscoverySchema, type ModelDiscovery } from '@/lib/contracts';
import { applyReadingPreferences } from '@/lib/body-font-size';
import { useI18n } from '@/components/i18n-provider';
import { ReadingSaveFailure } from './settings-appearance';
import { SettingsContent, WikiLanguageFailure, type WikiLanguageSave } from './settings-content';
import { SettingsNav } from './settings-nav';
import { useViewportWidth } from './workspace-layout';
import { DEFAULT_CATEGORY, getSettingsCategories, type CategoryId } from './settings-categories';
import { useReadingPreferences, type ReadingControl, type WriteSettings } from './use-reading-preferences';

type SettingsFocus = RefObject<DialogFocusSession | null>;

export function SettingsDialog({ focusSession }: { focusSession?: SettingsFocus }) {
  const open = useUIStore((s) => s.settingsDialogOpen);
  const session = useDialogSession(open);
  const presence = useMotionPresence(open);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) => requestSettings({ signal }),
    enabled: open,
    staleTime: 30000,
    retry: false,
  });
  const api = useApiFetch();
  // 每次打开独立取数。切换设置分类不重查，旧会话的迟到响应不会覆盖新会话。
  const discovery = useQuery({
    queryKey: ['model-discovery', session],
    enabled: open,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async (): Promise<ModelDiscovery> => {
      const response = await api('/api/settings/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'discover' }),
      });
      if (!response.ok) throw new Error('CLI discovery failed');
      return ModelDiscoverySchema.parse(await response.json());
    },
  });
  const { mutateAsync: write } = useMutation({
    scope: { id: 'app-settings' },
    mutationFn: async (patch: AppSettingsPatch) => {
      await client.cancelQueries({ queryKey: settingsKey });
      return requestSettings({
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
    },
    onError: async (_error, patch) => {
      // 提交时连接可能已发生变化，刷新账号选项，避免重复提交失效的选择。
      if (patch.webSearchProvider) await client.invalidateQueries({ queryKey: settingsKey });
    },
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey: settingsKey });
      client.setQueryData(settingsKey, data);
      applyReadingPreferences(document.documentElement, data);
    },
  });
  useEffect(() => {
    // 另一台设备可能修改了偏好。仅消费完整有效的服务端数据。
    if (!open || !query.data) return;
    applyReadingPreferences(document.documentElement, query.data);
  }, [query.data, open]);
  // 通用设置会在切换分类时卸载。由弹窗持有提交状态，仍通过同一个串行写入入口。
  const language = useMutation({
    mutationFn: (wikiLanguage: string) => write({ wikiLanguage }),
    retry: false,
  });
  const reading = useReadingPreferences(open, write);
  if (!presence.present) {
    return reading.status === 'error' || language.isError ? (
      <div className="fixed bottom-4 left-1/2 z-overlay w-[min(94vw,500px)] -translate-x-1/2 rounded-xl border border-border bg-surface px-4 py-1 shadow-lg">
        {reading.status === 'error' && <ReadingSaveFailure control={reading} />}
        {language.isError && <WikiLanguageFailure language={language} />}
      </div>
    ) : null;
  }
  return (
    <SettingsSurface
      session={session}
      focusSession={focusSession}
      open={open}
      motion={presence.props}
      settings={query.data}
      discovery={discovery.isError ? null : discovery.data}
      failed={query.isError}
      retry={() => void query.refetch()}
      write={write}
      reading={reading}
      language={language}
    />
  );
}

function SettingsSurface({
  session,
  focusSession,
  discovery,
  open,
  motion,
  settings,
  failed,
  retry,
  write,
  reading,
  language,
}: {
  session: number;
  focusSession?: SettingsFocus;
  discovery?: ModelDiscovery | null;
  open: boolean;
  motion: MotionProps;
  settings?: WorkspaceSettings;
  failed: boolean;
  retry: () => void;
  write: WriteSettings;
  reading: ReadingControl;
  language: WikiLanguageSave;
}) {
  const { t } = useI18n();
  const close = useUIStore((s) => s.closeSettingsDialog);
  const [query, search] = useState('');
  const [selected, select] = useState<CategoryId>(DEFAULT_CATEGORY);
  const [dirty, setDirty] = useState<Set<CategoryId>>(new Set());
  const [pendingWebNotice, setPendingWebNotice] = useState(false);
  const [lastSession, setLastSession] = useState(session);
  if (session !== lastSession) {
    setLastSession(session);
    search('');
    select(DEFAULT_CATEGORY);
    setDirty(new Set());
    setPendingWebNotice(false);
  }
  const report = useCallback((id: CategoryId, value: boolean, keepNotice = false) => {
    if (id === 'web') setPendingWebNotice(keepNotice);
    setDirty((old) => {
      if (old.has(id) === value) return old;
      const next = new Set(old);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const categories = getSettingsCategories(t, query);
  const active = categories.find((item) => item.id === selected)?.id ?? categories[0]?.id;
  const dismiss = () => {
    if (!dirty.size || window.confirm(t('settings.discard'))) close();
  };
  const viewport = useViewportWidth();
  const focusRef = useDialogFocus(open, true, dismiss, focusSession);
  // 隐藏期间被撤销的最后一项草稿仍需提示一次，不能算作未保存修改。
  if (pendingWebNotice && active === 'web') setPendingWebNotice(false);
  const mounted = getSettingsCategories(t).filter((item) =>
    item.id === active || dirty.has(item.id) || (item.id === 'web' && pendingWebNotice),
  );
  const problem =
    failed && (!settings || (!!active && ['general', 'appearance', 'models', 'web'].includes(active)));
  const mobile = viewport > 0 && viewport < 1024;
  const noticeRef = useRef<HTMLDivElement>(null);
  const previousHeight = useRef(0);
  useLayoutEffect(() => {
    // 跨分类保存可能在开始编辑后才失败。抵消提示的高度差，保留光标与手动滚动位置。
    const notice = noticeRef.current;
    const panel = notice?.parentElement;
    const height = notice?.childElementCount ? notice.offsetHeight : 0;
    const delta = height - previousHeight.current;
    previousHeight.current = height;
    if (!notice || !panel || !delta) return;
    if (panel.contains(document.activeElement) && !notice.contains(document.activeElement)) {
      panel.scrollTop += delta;
    } else if (delta > 0) {
      panel.scrollTop = 0;
    }
  }, [active, viewport, problem, language.isError, reading.status]);
  const notices = (
    <>
      {language.isError && (
        <div className="border-b border-border px-4">
          <WikiLanguageFailure language={language} />
        </div>
      )}
      {active !== 'appearance' && reading.status === 'error' && (
        <div className="border-b border-border px-4">
          <ReadingSaveFailure control={reading} />
        </div>
      )}
      {problem && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-6 py-2 text-sm text-danger"
        >
          {t('settings.loadError')}
          <Button size="sm" intent="outline" onClick={retry}>
            {t('common.retry')}
          </Button>
        </div>
      )}
    </>
  );
  return (
    <div
      {...motion}
      data-motion="dialog"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
      className="fixed inset-0 z-command grid place-items-center bg-overlay/40 p-2 backdrop-blur-sm sm:p-5"
    >
      <div
        ref={focusRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
        className="settings-window"
      >
        <header className="flex h-[54px] shrink-0 items-center justify-between gap-3 border-b border-border pl-5 pr-3">
          <h2 id="settings-dialog-title" className="text-base font-semibold">
            {t('settings.title')}
          </h2>
          <IconButton
            data-initial-focus={mobile || undefined}
            onClick={dismiss}
            aria-label={t('settings.close')}
          >
            <X />
          </IconButton>
        </header>
        <div className="settings-body" key={session}>
          <SettingsNav
            items={categories}
            active={active}
            onSelect={select}
            dirty={dirty}
            query={query}
            onSearch={search}
          />
          <div className="flex min-h-0 min-w-0 flex-col overflow-y-auto">
            {(!mobile || !active) && notices}
            {!active && (
              <div className="m-auto px-4 text-center">
                <h3 className="mb-3 font-semibold">{t('settings.empty')}</h3>
                <Button intent="outline" onClick={() => search('')}>
                  {t('filters.reset')}
                </Button>
              </div>
            )}
            {mounted.map((item) => (
              <div
                key={item.id}
                hidden={active !== item.id}
                className="settings-panel min-h-0 flex-1 overflow-y-auto overscroll-contain"
              >
                {mobile && active === item.id && <div ref={noticeRef}>{notices}</div>}
                <SettingsContent
                  category={item}
                  search={query}
                  discovery={discovery}
                  settings={settings}
                  unavailable={failed}
                  reading={reading}
                  language={language}
                  write={write}
                  report={report}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
