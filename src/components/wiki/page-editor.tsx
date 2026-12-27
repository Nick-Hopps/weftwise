'use client';

import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Columns2, Eye, PencilLine, FileDiff } from 'lucide-react';
import { fetchSubjects } from '@/components/subjects/subjects-api';
import { useApiFetch } from '@/lib/api-fetch';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { useUIStore } from '@/stores/ui-store';
import { withSubjectParam } from '@/lib/subject-nav';
import { cn } from '@/lib/cn';
import type { EditorSnapshot, ReadingLocation } from '@/lib/contracts';
import { Button } from '@/components/ui/button';
import { OverlayPortal } from '@/components/ui/overlay-portal';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MdEditor } from './md-editor';
import { useOnDemandComponent } from '@/hooks/use-on-demand-component';
import { pageEditorPagesQueryOptions } from './page-editor-pages-query';
import { isEditorSave } from '@/lib/workspace-shortcuts';
import { hasWorkspaceOverlay } from '@/components/layout/workspace-layout';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { useI18n } from '@/components/i18n-provider';
import {
  carryReadingPosition,
  editorHeader,
  getDraft,
  removeDraft,
  storeDraft,
  takeReadingPosition,
  type EditorDraft,
  type EditorView,
} from './editor-state';
import { EditorCompare } from './editor-compare';
import { EditorTools } from './editor-tools';

const loadPreview = () => import('./deferred-editor-preview').then((m) => m.DeferredEditorPreview);

const INVALIDATE_KEYS = [
  'pages',
  'page-detail',
  'graph',
  'search',
  'jobs',
  'backlinks',
  'context',
  'frontmatter',
  'reading-progress-list',
  'reading-progress',
];
const viewKey = 'wiki:editor-view';
const emptyPosition: ReadingLocation = { ratio: 0, block: null, headingId: null };

function preferredView(): EditorView {
  if (typeof window === 'undefined' || window.innerWidth < 1024) return 'edit';
  try {
    const v = localStorage.getItem(viewKey);
    if (v === 'edit' || v === 'preview') return v;
  } catch {
    /* 无持久化时沿用分屏 */
  }
  return 'split';
}

export function PageEditor({ slug, expectedSubject }: { slug: string; expectedSubject?: string }) {
  const { t } = useI18n();
  const api = useApiFetch();
  const { id, slug: subjectSlug } = useCurrentSubject();
  const ready = !!id && (!expectedSubject || expectedSubject === subjectSlug);
  const directory = useQuery({
    queryKey: ['subjects'],
    queryFn: fetchSubjects,
    enabled: !ready,
    staleTime: 30000,
  });
  const query = useQuery({
    queryKey: ['editor', id, slug],
    enabled: ready,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: 30_000,
    queryFn: async ({ signal }) => {
      const res = await api('/api/pages/' + slug + '?view=edit', { signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data: EditorSnapshot = await res.json();
      if (data.subjectId !== id || !data.version || typeof data.raw !== 'string')
        throw new Error('Editor identity mismatch');
      return data;
    },
  });
  const fallback = ready && query.isError ? getDraft(id, slug)?.base : undefined;
  const snapshot = query.data ?? fallback;
  if (
    !ready &&
    (directory.isError ||
      (directory.data && expectedSubject && !directory.data.some((item) => item.slug === expectedSubject)))
  ) {
    return (
      <div role="alert" className="space-y-3 p-8 text-sm">
        <p>{t('edit.noSubject')}</p>
        <Button intent="outline" onClick={() => void directory.refetch()}>
          {t('common.retry')}
        </Button>
      </div>
    );
  }
  if (!ready || !snapshot) {
    if (query.isError)
      return (
        <div role="alert" className="space-y-3 p-8 text-sm text-danger">
          <p>{t('wiki.editor.loadError')}</p>
          <Button intent="outline" onClick={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      );
    return (
      <div role="status" className="m-6 animate-pulse p-4 text-sm text-foreground-secondary">
        {t(ready ? 'wiki.editor.loading' : 'edit.scope')}
      </div>
    );
  }
  return (
    <EditorDocument
      key={JSON.stringify([id, slug])}
      server={snapshot}
      subjectSlug={subjectSlug}
      requestedSlug={slug}
      offline={query.isError}
      retry={() => void query.refetch()}
    />
  );
}

function EditorDocument({
  server,
  subjectSlug,
  requestedSlug,
  offline,
  retry,
}: {
  server: EditorSnapshot;
  subjectSlug: string;
  requestedSlug: string;
  offline: boolean;
  retry: () => void;
}) {
  const { t } = useI18n();
  const { key } = useShortcuts();
  const { subjectId, slug } = server;
  const client = useQueryClient();
  const api = useApiFetch();
  const router = useRouter();
  const [initial] = useState(() => getDraft(subjectId, requestedSlug));
  const otherDrafts = useMemo(
    () =>
      [slug, ...(server.previousSlugs ?? [])].filter(
        (path) => path !== requestedSlug && !!getDraft(subjectId, path),
      ),
    [subjectId, slug, server.previousSlugs, requestedSlug],
  );
  const [work, setWork] = useState<EditorDraft | null>(initial);
  const latestWork = useRef(work);
  const mounted = useRef(true);
  const [view, setView] = useState(preferredView);
  const showPreview = view !== 'edit';
  const { Component: Preview, failed, retry: retryPreview } = useOnDemandComponent(showPreview, loadPreview);
  const { data: titleSlugMap } = useQuery(pageEditorPagesQueryOptions(api, showPreview ? subjectId : null));
  const [storageError, setStorageError] = useState(false);
  const [error, setError] = useState('');
  const [comparing, showCompare] = useState(
    Boolean(initial && initial.base.version !== server.version && initial.text !== server.raw),
  );
  const source = useRef<HTMLElement>(null);
  const preview = useRef<HTMLElement>(null);
  const origin = useRef<ReadingLocation | null>(null);
  const ratio = useRef(initial?.ratio ?? 0);
  const scrollIntent = useRef(false);
  const moved = useRef(false);
  const saving = useRef(false);
  const positionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushPosition = useCallback(() => {
    if (positionTimer.current !== null) clearTimeout(positionTimer.current);
    positionTimer.current = null;
    const draft = latestWork.current;
    const area = source.current?.querySelector('textarea');
    if (!draft || !area) return;
    if (draft.cursor === area.selectionStart && draft.ratio === ratio.current) return;
    const next = { ...draft, cursor: area.selectionStart, ratio: ratio.current };
    latestWork.current = next;
    if (!storeDraft(next) && mounted.current) setStorageError(true);
  }, []);
  const trackPosition = () => {
    if (!latestWork.current || positionTimer.current !== null) return;
    positionTimer.current = setTimeout(flushPosition, 200);
  };
  useLayoutEffect(() => {
    window.addEventListener('pagehide', flushPosition);
    return () => {
      window.removeEventListener('pagehide', flushPosition);
      flushPosition();
    };
  }, [flushPosition]);
  const markIntent = () => {
    scrollIntent.current = true;
  };
  const base = work?.base ?? server;
  const current = work?.text ?? server.raw;
  const dirty = current !== server.raw;
  const conflict = dirty && base.version !== server.version;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      flushPosition();
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, flushPosition]);
  const [entrySource] = useState(current);
  const readPosition = useCallback(() => {
    if (!origin.current)
      origin.current = takeReadingPosition('editor', subjectId, requestedSlug) ?? emptyPosition;
    return origin.current;
  }, [subjectId, requestedSlug]);
  useLayoutEffect(() => {
    const position = readPosition();
    if (!initial) ratio.current = position.ratio;
    const root = source.current;
    if (!root) return;
    const restore = () => {
      const editor = root.querySelector('textarea');
      if (!editor) return false;
      // 阅读块偏移针对原文件。textarea 把 CRLF 变成 LF，编辑位置要使用相同的坐标。
      const offset = (editorHeader(entrySource)?.[0].length ?? 0) + (position.block?.start ?? 0);
      const caret =
        initial?.cursor ?? (position.block ? entrySource.slice(0, offset).replace(/\r\n?/g, '\n').length : 0);
      if (caret > 0) editor.setSelectionRange(caret, caret);
      editor.scrollTop = Math.max(0, editor.scrollHeight - editor.clientHeight) * ratio.current;
      return true;
    };
    if (restore()) return;
    const observer = new MutationObserver(() => {
      if (restore()) observer.disconnect();
    });
    observer.observe(root, { subtree: true, childList: true });
    return () => observer.disconnect();
  }, [initial, readPosition, entrySource]);
  useLayoutEffect(() => {
    for (const viewport of [source.current?.querySelector('textarea'), preview.current]) {
      if (viewport && viewport.clientHeight)
        viewport.scrollTop = ratio.current * Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    }
    const pane = preview.current;
    const position = readPosition();
    if (!pane || !position.block || initial || moved.current) return;
    const align = () => {
      if (scrollIntent.current) return;
      const prefix = editorHeader(server.raw)?.[0].length ?? 0;
      const hit = pane.querySelector<HTMLElement>(
        '[data-md-block-start="' + (prefix + position.block!.start) + '"]',
      );
      if (hit) pane.scrollTop += hit.getBoundingClientRect().top - pane.getBoundingClientRect().top - 32;
    };
    align();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(align);
    observer.observe(pane.querySelector('article') ?? pane);
    return () => observer.disconnect();
  }, [view, Preview, readPosition, initial, server.raw]);
  useLayoutEffect(() => {
    const pane = preview.current;
    if (view !== 'split' || !pane || typeof ResizeObserver === 'undefined') return;
    // 键盘压缩时预览可能被 CSS 暂时隐藏，分屏模式本身没有变化。
    // 以重新排版后的源码可滚范围为准。未操作过的阅读锚点仍由上面的定位逻辑负责。
    const observer = new ResizeObserver(() => {
      if (!moved.current || !pane.clientHeight) return;
      const area = source.current?.querySelector('textarea');
      if (!area?.clientHeight) return;
      const range = area.scrollHeight - area.clientHeight;
      if (range > 0) pane.scrollTop = (area.scrollTop / range) * Math.max(0, pane.scrollHeight - pane.clientHeight);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [view]);
  function syncScroll(el: HTMLElement, to: HTMLElement | null) {
    const range = el.scrollHeight - el.clientHeight;
    if (!scrollIntent.current || range <= 0 || !el.clientHeight) return;
    const value = el.scrollTop / range;
    if (Math.abs(value - ratio.current) < 0.001) return;
    ratio.current = value;
    moved.current = true;
    trackPosition();
    if (view === 'split' && to && to.clientHeight)
      to.scrollTop = value * Math.max(0, to.scrollHeight - to.clientHeight);
  }
  function chooseView(next: EditorView) {
    setView(next);
    if (window.innerWidth >= 1024)
      try {
        localStorage.setItem(viewKey, next);
      } catch {
        /* 布局仍可切换 */
      }
  }
  function change(text: string, baseline = base) {
    const area = source.current?.querySelector('textarea');
    const draft = {
      base: baseline,
      requestedSlug,
      text,
      cursor: area?.selectionStart ?? 0,
      ratio: ratio.current,
    };
    latestWork.current = draft;
    setWork(draft);
    setError('');
    setStorageError(!storeDraft(draft));
  }
  function leave() {
    flushPosition();
    const position = readPosition();
    const near = !moved.current || Math.abs(position.ratio - ratio.current) < 0.015;
    carryReadingPosition(
      'reader',
      subjectId,
      slug,
      near ? position : { ...emptyPosition, ratio: ratio.current },
    );
    router.push(withSubjectParam('/wiki/' + slug, subjectSlug));
  }
  function discard() {
    removeDraft(base, undefined, requestedSlug);
    latestWork.current = null;
    setWork(null);
    setError('');
    setStorageError(false);
    showCompare(false);
  }

  const save = useMutation({
    mutationFn: async ({ text, base }: EditorDraft) => {
      const res = await api('/api/pages/' + slug, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text, subjectId, baseVersion: base.version }),
      });
      const body = (await res.json().catch(() => ({}))) as EditorSnapshot & {
        referencesUpdated?: number;
        latest?: EditorSnapshot;
        code?: string;
        error?: string;
        details?: string[];
      };
      if (res.status === 409 && body.latest?.subjectId === subjectId && body.latest.slug === slug)
        return {
          type: 'conflict' as const,
          latest: body.latest,
          related: body.code === 'REFERENCE_VERSION_CONFLICT',
        };
      if (!res.ok) {
        if (res.status === 404) throw new Error(t('edit.missing'));
        if (body.code === 'INVALID_FRONTMATTER') throw new Error(t('edit.frontmatter'));
        throw new Error(
          [t('edit.saveFailed'), ...(Array.isArray(body.details) ? body.details : [])].join('\n'),
        );
      }
      if (!body.version || body.slug !== slug || body.subjectId !== subjectId || typeof body.raw !== 'string')
        throw new Error(t('edit.saveFailed'));
      return { type: 'saved' as const, page: body };
    },
    onSettled: () => {
      saving.current = false;
    },
    onSuccess: async (result, sent) => {
      const active = () => mounted.current && useUIStore.getState().currentSubjectId === subjectId;
      const queryKey = ['editor', subjectId, requestedSlug];
      await client.cancelQueries({ queryKey });
      if (result.type === 'conflict') {
        if (!active()) return;
        client.setQueryData(queryKey, result.latest);
        if (result.related) setError(t('edit.reference'));
        else showCompare(true);
        return;
      }
      const page = result.page;
      removeDraft(sent.base, sent.text, requestedSlug);
      if (active()) {
        client.setQueryData(queryKey, page);
        if (latestWork.current?.text === sent.text) discard();
        else if (latestWork.current) change(latestWork.current.text, page);
      }
      await Promise.all(INVALIDATE_KEYS.map((key) => client.invalidateQueries({ queryKey: [key] })));
      if (!active() || latestWork.current) return;
      if (page.referencesUpdated)
        try {
          sessionStorage.setItem(
            'wiki:retitle-notice',
            t('wiki.editor.referencesUpdated', { count: page.referencesUpdated }),
          );
        } catch {
          /* 已写入 */
        }
      leave();
      router.refresh();
    },
  });
  // 保存期间即使撤销到旧原文，也必须把这次输入留给新版本，不能当作干净草稿清理。
  useEffect(() => {
    if (!save.isPending && !saving.current && work && work.text === server.raw) {
      // setQueryData 立即更新缓存，组件拿到对应的 server 属性要晚一次渲染。
      const latest = client.getQueryData<EditorSnapshot>(['editor', subjectId, requestedSlug]);
      if (latest?.version !== server.version) return;
      removeDraft(work.base, work.text, requestedSlug);
      latestWork.current = null;
      setWork(null);
      showCompare(false);
    }
  }, [server, work, save.isPending, client, subjectId, requestedSlug]);
  const canSave = dirty && !!current.trim() && !save.isPending && !offline;
  function submit() {
    if (!canSave || saving.current) return;
    if (conflict) {
      showCompare(true);
      return;
    }
    setError('');
    if (work) {
      saving.current = true;
      save.mutate(work, { onError: (e) => setError(e.message) });
    }
  }
  const visibleError =
    error || (storageError ? t('edit.storageFailed') : offline ? t('wiki.editor.loadError') : '');
  return (
    <div
      data-editor=""
      data-ask-ai-ignore=""
      className="workspace-editor flex h-full min-h-0 min-w-0 flex-col bg-canvas"
      onKeyDown={(event) => {
        if (!isEditorSave(event.nativeEvent) || hasWorkspaceOverlay()) return;
        event.preventDefault();
        if (!event.repeat && !comparing) submit();
      }}
    >
      <header className="editor-header">
        <div className="min-w-0">
          <h1 title={server.title} className="truncate text-base font-semibold">
            {server.title}
          </h1>
          <p
            role="status"
            className={cn('mt-0.5 truncate text-xs', dirty ? 'text-warning' : 'text-foreground-tertiary')}
          >
            {dirty ? t(storageError ? 'wiki.editor.unsaved' : 'edit.draft') : t('wiki.editor.editing')}
          </p>
        </div>
        <Tabs value={view} onValueChange={(v) => chooseView(v as EditorView)} className="editor-views">
          <TabsList aria-label={t('edit.view')} className="h-9">
            {(
              [
                ['edit', PencilLine],
                ['split', Columns2],
                ['preview', Eye],
              ] as const
            ).map(([key, Icon]) => (
              <TabsTrigger key={key} value={key} className="h-7 gap-1.5 px-3 text-xs">
                <Icon className="h-3.5 w-3.5" aria-hidden />
                {t(('edit.' + key) as 'edit.edit' | 'edit.split' | 'edit.preview')}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            intent="ghost"
            aria-label={t('edit.reader')}
            title={t('edit.reader')}
            disabled={save.isPending}
            onClick={() => {
              if (!storageError || window.confirm(t('wiki.editor.discard'))) leave();
            }}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            <span className="hidden xl:inline">{t('edit.reader')}</span>
          </Button>
          {dirty && (
            <Button
              size="sm"
              intent="ghost"
              disabled={save.isPending}
              onClick={() => {
                if (window.confirm(t('wiki.editor.discard'))) {
                  discard();
                  leave();
                }
              }}
            >
              {t('common.cancel')}
            </Button>
          )}
          <Button
            size="sm"
            intent="primary"
            aria-keyshortcuts={key('save').aria}
            title={t(conflict ? 'edit.versions' : 'common.save') + ' · ' + key('save').display}
            onClick={submit}
            loading={save.isPending}
            disabled={!canSave}
          >
            {conflict ? <FileDiff className="h-4 w-4" /> : <Check className="h-4 w-4" />}
            <span className="editor-action-label">{t(conflict ? 'edit.versions' : 'common.save')}</span>
          </Button>
        </div>
      </header>
      {(visibleError || conflict || requestedSlug !== slug || otherDrafts.length > 0) && (
        <div
          className="flex max-h-[20dvh] shrink-0 items-center gap-2 overflow-auto border-b border-border bg-surface px-5 py-2 text-sm text-warning"
          role="alert"
        >
          <div className="min-w-0 break-words">
            {requestedSlug !== slug && <p>{t('edit.moved', { slug })}</p>}
            {(visibleError || conflict) && (
              <p className="whitespace-pre-wrap">{visibleError || t('edit.version')}</p>
            )}
            {otherDrafts.map((path) => (
              <Link
                key={path}
                prefetch={false}
                href={withSubjectParam('/wiki/edit/' + path, subjectSlug)}
                onClick={(event) => {
                  if (storageError && !window.confirm(t('wiki.editor.discard'))) event.preventDefault();
                }}
                className="focus-ring block text-link underline"
              >
                {t('edit.otherDraft', { slug: path })}
              </Link>
            ))}
          </div>
          {offline && (
            <Button intent="ghost" size="sm" onClick={retry}>
              {t('common.retry')}
            </Button>
          )}
        </div>
      )}
      <div
        className="editor-panes"
        data-view={view}
        onPointerDownCapture={markIntent}
        onKeyDownCapture={markIntent}
        onWheelCapture={markIntent}
        onTouchStartCapture={markIntent}
      >
        <section
          className="editor-source"
          hidden={view === 'preview'}
          ref={source}
          onSelect={trackPosition}
          onScrollCapture={(e) => {
            if (e.target instanceof HTMLTextAreaElement) syncScroll(e.target, preview.current);
          }}
        >
          <EditorTools root={source} change={change} />
          <div className="min-h-0 flex-1 overflow-hidden">
            <MdEditor value={current} onChange={change} />
          </div>
          <div className="flex shrink-0 items-center justify-between border-t border-border-subtle px-4 py-2 text-xs text-foreground-tertiary">
            <span>{t('source.format.markdown')}</span>
            <span className="tabular-nums">{t('edit.chars', { count: current.length })}</span>
          </div>
        </section>
        {showPreview && (
          <section
            aria-label={t('edit.preview')}
            ref={preview}
            onScroll={(e) => syncScroll(e.currentTarget, source.current?.querySelector('textarea') ?? null)}
            className="editor-preview"
          >
            {Preview ? (
              <Preview source={current} titleSlugMap={titleSlugMap} slug={slug} />
            ) : failed ? (
              <div role="alert" className="flex items-center gap-2 py-5 text-sm text-danger">
                {t('edit.previewFailed')}
                <Button intent="outline" onClick={retryPreview}>{t('common.retry')}</Button>
              </div>
            ) : (
              <p className="py-5 text-sm text-foreground-secondary" aria-live="polite">{t('common.loading')}</p>
            )}
          </section>
        )}
      </div>
      <OverlayPortal>
        {comparing && conflict && (
          <EditorCompare
            base={base.raw}
            mine={current}
            latest={server.raw}
            close={() => showCompare(false)}
            takeLatest={discard}
            review={(text) => {
              change(text, server);
              chooseView(window.innerWidth >= 1024 ? 'split' : 'edit');
              showCompare(false);
            }}
          />
        )}
      </OverlayPortal>
    </div>
  );
}
