'use client';

import { createPortal } from 'react-dom';
import { useReadingSession } from '@/hooks/use-reading-session';
import { readingLabel } from '@/lib/reading-navigation';
import { ReadingFeedback, ReadingUpdates } from './reading-updates';
import { useReadingDock } from '@/components/layout/reading-dock';
import { withSubjectParam } from '@/lib/subject-nav';
import { readingInset, useReadingResizeAnchor } from './use-reading-resize-anchor';
import { hasWorkspaceOverlay, ReaderLayoutContext } from '@/components/layout/workspace-layout';
import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Columns2,
  History,
  FileCode2,
  FileText,
  Globe,
  ExternalLink,
  Link2,
  Loader2,
  NotebookPen,
  X,
} from 'lucide-react';
import { ReadingFooter } from './reading-footer';
import { ReadingConnections } from './reading-connections';
import PageRenderer from './page-renderer';
import { HtmlSourceFrame } from './html-source-frame';
import { UrlSourcePreview } from './url-source-preview';
import { OverlayPortal, useOverlayMotion } from '@/components/ui/overlay-portal';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { IconButton } from '@/components/ui/icon-button';
import { PageActions } from './page-actions';
import { SelectionAskButton } from './selection-ask-button';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { ExplainCardControls } from './explain-card';
import { ExplainCardsLayer } from './explain-cards-layer';
import { HighlightsLayer } from './highlights-layer';
import { useMatchesMobile } from '@/hooks/use-matches-mobile';
import { useExplainCards } from '@/hooks/use-explain-cards';
import { usePageHighlights } from '@/hooks/use-highlights';
import { ReadingProgress } from './reading-progress';
import { usePageReadBeacon } from './use-page-read-beacon';
import { ArticleToc } from './article-toc';
import { SectionLabel } from '@/components/ui/panel';
import { useApiFetch } from '@/lib/api-fetch';
import { renderMarkdown } from '@/lib/markdown-client';
import { cn } from '@/lib/cn';
import { findScrollContainer, restoreViewportTop, viewportTopWithin } from '@/lib/scroll-anchor';
import { extractArticleToc } from '@/lib/article-toc';
import type { PageSourceDoc, PageSourceFormat, ReadingConnectionsData, ReadingFooterData, ReadingScope } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';

interface BacklinkItem {
  key: string;
  href: string;
  title: string;
}

interface WikiReadingViewProps {
  content: string;
  rawContent?: string;
  slug: string;
  title: string;
  tags: string[];
  sources: string[];
  created: string;
  updated: string;
  titleSlugMap: Record<string, string>;
  editHref: string;
  subjectSlug: string;
  backlinks: BacklinkItem[];
  connections?: ReadingConnectionsData;
  reading?: ReadingScope;
  footer?: ReadingFooterData;
  /** How many ingested source documents back this page (drives the toggle). */
  sourceCount: number;
}

const SPLIT_KEY = 'wiki:split';

/** 并入后补偿阅读位置的有效窗口：覆盖「删卡 + RSC 刷新」两步落地，过后不再纠正。 */
const ANCHOR_RESTORE_WINDOW_MS = 2_000;
/** 补偿次数上限：正常就是「卡片列表刷新」+「正文刷新」两次提交。 */
const ANCHOR_RESTORE_MAX_RUNS = 2;

interface PendingAnchor {
  blockStart: string;
  viewportTop: number;
  at: number;
  runs: number;
}

/**
 * 从卡片占位符往前找锚点块。同一个块上挂多张卡片时占位符是**相邻堆叠**的
 * （卡片层逐张 `insertAdjacentElement('afterend')`，后插的排在前面），所以不能
 * 只看 `previousElementSibling`——那样第二张之后的卡片一律取不到块，补偿静默
 * 失效、跳变原样复发（评审 I-1）。
 */
function findAnchorBlock(slot: Element): HTMLElement | null {
  for (let node = slot.previousElementSibling; node; node = node.previousElementSibling) {
    const el = node as HTMLElement;
    if (el.dataset.mdBlockStart) return el;
    if (el.dataset.explainCardSlot === undefined) return null; // 相邻的只可能是同块的占位符
  }
  return null;
}

/**
 * 记下某卡片锚点块当前在滚动视口里的位置。锚点块本身在插入点之前，
 * 其 `data-md-block-start` 偏移不受并入影响，刷新后可原样找回。
 * 未锚定卡片（降级到页尾那一区）没有块可参照，返回 null 不补偿。
 */
function captureCardAnchor(root: HTMLElement | null, cardId: string): PendingAnchor | null {
  const slot = root?.querySelector(`[data-explain-card-slot="${CSS.escape(cardId)}"]`);
  const block = slot ? findAnchorBlock(slot) : null;
  const blockStart = block?.dataset.mdBlockStart;
  if (!block || !blockStart) return null;
  const container = findScrollContainer(block);
  if (!container) return null;
  return { blockStart, viewportTop: viewportTopWithin(container, block), at: Date.now(), runs: 0 };
}

function restoreCardAnchor(root: HTMLElement | null, pending: PendingAnchor): void {
  // 查询限定在正文容器内：块 offset 只在一篇正文里唯一，同页其它 Markdown
  // 渲染点（分栏的 Sources 面板）用的是同一套 data 属性命名。
  const block = root?.querySelector(`[data-md-block-start="${CSS.escape(pending.blockStart)}"]`);
  const container = block ? findScrollContainer(block) : null;
  if (!block || !container) return;
  restoreViewportTop(container, block, pending.viewportTop);
}

export default function WikiReadingView(props: WikiReadingViewProps) {
  const { backlinks, connections, reading, footer, sourceCount, editHref, ...rendererProps } = props;
  const { slug } = rendererProps;
  const apiFetch = useApiFetch();
  const articleRef = useRef<HTMLDivElement>(null);

  const [split, setSplit] = useState(false);
  const [docs, setDocs] = useState<PageSourceDoc[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { t } = useI18n();
  const canSplit = sourceCount > 0;
  const showSplit = split && canSplit;
  const isMobile = useMatchesMobile();
  const scrollInColumn = showSplit && !isMobile;
  const reportReader = useContext(ReaderLayoutContext);
  useLayoutEffect(() => {
    reportReader({ slug, subjectSlug: props.subjectSlug, comparing: scrollInColumn });
    return () => reportReader(null);
  }, [reportReader, slug, props.subjectSlug, scrollInColumn]);
  const layoutAnchor = useRef<{ start: string; top: number } | null>(null);
  const changeSplit = useCallback(
    (next: boolean) => {
      const root = articleRef.current;
      if (root && !isMobile) {
        const container = scrollInColumn ? root : findScrollContainer(root);
        if (container && container.scrollTop > 0) {
          const inset = readingInset(root);
          const top = container.getBoundingClientRect().top + inset;
          const block = Array.from(root.querySelectorAll<HTMLElement>('[data-md-block-start]')).find(
            (el) => el.getBoundingClientRect().bottom > top + 32,
          );
          if (block)
            layoutAnchor.current = {
              start: block.dataset.mdBlockStart!,
              top: viewportTopWithin(container, block) - inset,
            };
        }
      }
      setSplit(next);
    },
    [isMobile, scrollInColumn],
  );
  const closeSources = useCallback(() => changeSplit(false), [changeSplit]);
  useReadingResizeAnchor(articleRef, scrollInColumn, props.content, layoutAnchor);
  useEffect(() => {
    if (!scrollInColumn) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !e.repeat && !hasWorkspaceOverlay())
        closeSources();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [scrollInColumn, closeSources]);

  // Restore the reader's split preference after hydration (avoids SSR mismatch).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    setSplit(window.localStorage.getItem(SPLIT_KEY) === '1');
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(SPLIT_KEY, split ? '1' : '0');
  }, [split]);

  // Reset the toggle when navigating to a page with no sources.
  useEffect(() => {
    if (!canSplit) setSplit(false);
  }, [canSplit]);

  // Drop cached sources when navigating between pages.
  useEffect(() => {
    setDocs(null);
    setError(null);
  }, [props.subjectSlug, slug]);

  // Fetch source documents lazily, the first time the panel is opened.
  // Deps are intentionally minimal: including `loading`/`apiFetch` here would
  // cancel the in-flight request on the next render and deadlock the spinner.
  useEffect(() => {
    if (!showSplit || docs !== null) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await apiFetch(`/api/sources?slug=${encodeURIComponent(slug)}`);
        if (!res.ok) throw new Error(`Failed to load sources (${res.status})`);
        const data = (await res.json()) as { sources: PageSourceDoc[] };
        if (!cancelled) setDocs(data.sources ?? []);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSplit, docs, slug, props.subjectSlug]);

  const subject = useCurrentSubject();
  const canAnnotate = Boolean(subject.id && subject.slug === props.subjectSlug);
  const session = useReadingSession({ articleRef, inColumn: scrollInColumn, slug, content: props.content, reading });
  const tracking = reading && canAnnotate && subject.id === reading.subjectId;
  const explainCards = useExplainCards(slug, props.subjectSlug);
  const pageHighlights = usePageHighlights(canAnnotate ? slug : null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => setFailure(null), [props.subjectSlug, slug]);
  const saveHighlight = async (operation: Promise<void>) => {
    setFailure(null);
    try {
      await operation;
    } catch {
      setFailure(t('highlight.changeError'));
    }
  };
  const router = useRouter();
  // 并入会分两步改变页面高度（卡片被删 + 正文插入新内容），而整篇正文的 DOM 节点
  // 在 RSC 刷新时被 React 全部换掉，浏览器的 scroll anchoring 锚点随之失效——实测
  // 阅读位置会跳走上千像素。这里记住锚点块并在两步都落地后把它拉回原位。
  const pendingAnchorRef = useRef<PendingAnchor | null>(null);
  const mergeCardAndRefresh = useCallback(
    async (id: string) => {
      pendingAnchorRef.current = captureCardAnchor(articleRef.current, id);
      try {
        await explainCards.mergeCard(id); // 失败由卡片组件的 run() 捕获展示
      } catch (err) {
        pendingAnchorRef.current = null;
        throw err;
      }
      router.refresh(); // 正文已在服务端变更，刷新 RSC 拿到并入后的内容
    },
    [explainCards.mergeCard, router], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // 卡片删除与正文刷新先后到达，卡片层的占位符还要在 effect 里重建；补偿在这段窗口内
  // 的每次相关提交都跑一遍（幂等，收敛到同一位置），窗口过后自动解除。
  useLayoutEffect(() => {
    const pending = pendingAnchorRef.current;
    if (!pending) return;
    // 窗口收得比例图轮询（5s）短，次数也有上限：并入的两步在同一个心跳里就落地了，
    // 窗口拖长只会让读者并入后主动滚走时被无关的列表刷新拽回原位（评审 Minor-4）。
    pending.runs += 1;
    if (Date.now() - pending.at > ANCHOR_RESTORE_WINDOW_MS || pending.runs > ANCHOR_RESTORE_MAX_RUNS) {
      pendingAnchorRef.current = null;
      return;
    }
    const restore = () => restoreCardAnchor(articleRef.current, pending);
    restore();
    const frame = requestAnimationFrame(restore);
    const timer = setTimeout(restore, 150);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [props.content, explainCards.cards]);
  const tocHeadings = useMemo(() => extractArticleToc(props.content), [props.content]);
  // memo 化：renderMarkdown 的 useMemo 依赖它，每次渲染新建对象会让整篇正文重渲。
  const interactive = useMemo(
    () => ({ pageSlug: slug, subjectSlug: props.subjectSlug }),
    [slug, props.subjectSlug],
  );

  // D5 读完埋点。挂一次即可——下面 split / 普通两个 return 分支互斥，
  // ReadingProgress 各渲染一次是因为它是 JSX 节点，hook 不能跟着分支走。
  usePageReadBeacon({
    containerRef: articleRef,
    useContainerScroll: scrollInColumn,
    slug,
    subjectSlug: props.subjectSlug,
  });

  const actions = (
    <PageActions
      editHref={editHref}
      sourceCount={sourceCount}
      splitOn={showSplit}
      onToggleSplit={() => changeSplit(!showSplit)}
    />
  );

  const article = (
    <div className="wiki-reading-layout">
      <ArticleToc managedAnchor={!!reading} headings={tocHeadings} containerRef={articleRef} useContainerScroll={scrollInColumn} />
      <div className="wiki-reading-body min-w-0">
        <PageRenderer
          {...rendererProps}
          // 全应用**唯一**构造 interactive 的地方：只有这里知道「当前语境是阅读」。
          // 换成 PageRenderer 自己拼，编辑器预览会立刻长出判分按钮（决策 9）。
          interactive={interactive}
          content={props.content}
          actions={actions}
          headerExtra={
            <>
              {tracking && (
                <ReadingUpdates key={reading.bodyVersion} reading={reading} session={session} slug={slug} title={props.title} />
              )}
              <ReadingConnections links={connections} subjectSlug={props.subjectSlug} />
              {explainCards.isError && (
                <div role="alert" className="mb-4 flex items-center gap-2 font-sans text-sm text-danger">
                  {t('explainCard.loadError')}
                  <button
                    type="button"
                    className="focus-ring text-link"
                    onClick={() => void explainCards.refetch()}
                  >
                    {t('common.retry')}
                  </button>
                </div>
              )}
              <ExplainCardControls cards={explainCards.cards} onCollapseAll={explainCards.collapseAll} />
            </>
          }
        />
        {footer
          ? <ReadingFooter data={footer} subjectSlug={props.subjectSlug} />
          : <Backlinks backlinks={backlinks} />}
      </div>
    </div>
  );

  const sources = (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-1 text-sm font-medium">
        {t('wiki.sources.count', { count: sourceCount })}
        <IconButton data-initial-focus aria-label={t('common.close')} onClick={closeSources}>
          <X />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1">
        <SourcesPane docs={docs} loading={loading} error={error} />
      </div>
    </div>
  );

  const dock = useReadingDock();
  const preparing = explainCards.generating && !explainCards.streaming;
  const annotations = (
    <>
      {canAnnotate &&
        dock?.infoSlot &&
        createPortal(
          <div className="space-y-4">
            <dl className="grid grid-cols-[1fr_auto] gap-3 text-[13px]">
              {tracking && (
                <>
                  <dt className="text-foreground-secondary">{t('reading.state')}</dt>
                  <dd className="text-right tabular-nums">
                    {session.record === undefined ? '—' : readingLabel(t, session.record)}
                  </dd>
                </>
              )}
              <dt className="text-foreground-secondary">{t('reader.highlightCount')}</dt>
              <dd className="tabular-nums">{pageHighlights.count ?? '—'}</dd>
              <dt className="text-foreground-secondary">{t('reader.noteCount')}</dt>
              <dd className="tabular-nums">{explainCards.count ?? '—'}</dd>
            </dl>
            <div className="flex flex-col items-start gap-1 border-t border-border-subtle pt-3 text-sm">
              {canSplit && (
                <button
                  type="button"
                  className="focus-ring inline-flex items-center gap-2 rounded py-1.5 text-link"
                  onClick={() => {
                    dock.slots?.onNavigate?.();
                    changeSplit(true);
                  }}
                >
                  <Columns2 aria-hidden className="h-4 w-4" />
                  {t('reader.compareDetails')}
                </button>
              )}
              <Link
                className="focus-ring inline-flex items-center gap-2 rounded py-1.5 text-foreground-secondary hover:text-link"
                href={withSubjectParam('/history', props.subjectSlug)}
                onClick={(event) => {
                  if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey)
                    dock.slots?.onNavigate?.();
                }}
              >
                <History aria-hidden className="h-4 w-4" />
                {t('reader.history')}
              </Link>
            </div>
          </div>,
          dock.infoSlot,
        )}
      <SelectionAskButton
        containerRef={articleRef}
        onExplain={
          canAnnotate && !explainCards.generating
            ? (selection) => {
                setFailure(null);
                void explainCards.explainSelection(selection).catch(() => setFailure(t('explainCard.failed')));
              }
            : undefined
        }
        onHighlight={
          canAnnotate ? (input) => void saveHighlight(pageHighlights.createHighlight(input)) : undefined
        }
      />
      <HighlightsLayer
        containerRef={articleRef}
        body={props.content}
        highlights={pageHighlights.highlights}
        onRecolor={(id, color) => saveHighlight(pageHighlights.recolorHighlight(id, color))}
        onRemove={(id) => saveHighlight(pageHighlights.removeHighlight(id))}
      />
      <ExplainCardsLayer
        containerRef={articleRef}
        body={props.content}
        cards={explainCards.cards}
        streaming={explainCards.streaming}
        stoppedId={explainCards.stoppedId}
        onRetry={explainCards.generating ? undefined : explainCards.retryCard}
        onStop={explainCards.stop}
        onPatch={explainCards.patchCard}
        onRemove={explainCards.removeCard}
        onMerge={mergeCardAndRefresh}
      />
      {tracking && !failure && !preparing && (
        <ReadingFeedback key={reading.bodyVersion} session={session} refresh={() => router.refresh()} />
      )}
      {(failure || preparing) && (
        <div
          role={failure ? 'alert' : 'status'}
          className="fixed bottom-6 left-1/2 z-overlay flex w-max max-w-[90vw] -translate-x-1/2 items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm shadow-lg"
        >
          {preparing ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              {t('explainCard.inProgress')}
              <button type="button" className="focus-ring text-link" onClick={explainCards.stop}>
                {t('explainCard.stop')}
              </button>
            </>
          ) : (
            <>
              {failure}
              <IconButton aria-label={t('common.close')} onClick={() => setFailure(null)}>
                <X />
              </IconButton>
            </>
          )}
        </div>
      )}
    </>
  );

  if (scrollInColumn) {
    return (
      <div className="flex flex-col lg:h-[calc(100vh-var(--header-height))]">
        <div className="grid grid-cols-1 lg:grid-cols-2 lg:flex-1 lg:min-h-0">
          <div ref={articleRef} className="wiki-reading-container relative min-w-0 lg:overflow-y-auto">
            <ReadingProgress containerRef={articleRef} useContainerScroll={scrollInColumn} />
            {article}
            {annotations}
          </div>
          <div className="min-w-0 border-t border-border bg-canvas lg:border-l lg:border-t-0 lg:min-h-0 lg:overflow-hidden">
            {sources}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={articleRef} className="wiki-reading-container relative flex min-h-full flex-col">
      <OverlayPortal>{showSplit && <SourceDrawer close={closeSources}>{sources}</SourceDrawer>}</OverlayPortal>
      <ReadingProgress containerRef={articleRef} />
      {article}
      {annotations}
    </div>
  );
}

function SourceDrawer({ close, children }: { close: () => void; children: React.ReactNode }) {
  const { t } = useI18n();
  const motion = useOverlayMotion();
  const ref = useDialogFocus(!motion?.inert, true, close);
  return (
    <div {...motion} data-motion="drawer-right" ref={ref} role="dialog" aria-modal="true"
      aria-label={t('wiki.sources.heading')} className="fixed inset-0 z-sheet flex justify-end bg-overlay/40"
      onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className="h-full min-w-0 w-full max-w-xl shadow-lg">{children}</div>
    </div>
  );
}

function Backlinks({ backlinks }: { backlinks: BacklinkItem[] }) {
  const { t } = useI18n();
  if (backlinks.length === 0) return null;
  return (
    <div className="mx-auto w-full max-w-[var(--reading-max-width)] px-5 pb-14 sm:px-8">
      <div className="border-t border-border-subtle pt-6">
        <SectionLabel className="mb-2 flex items-center gap-1.5">
          <Link2 className="h-3 w-3" />
          {t('wiki.linkedFrom')}
        </SectionLabel>
        <ul className="divide-y divide-border-subtle border-y border-border-subtle">
          {backlinks.map((bl) => (
            <li key={bl.key}>
              <Link
                href={bl.href}
                className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 py-2 text-sm font-medium text-foreground-secondary [overflow-wrap:anywhere] transition-colors hover:bg-accent-subtle hover:text-accent-strong focus-ring"
              >
                <Link2 className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                {bl.title}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ── Sources pane ──────────────────────────────────────────────────────────────

const FORMAT_ICON: Record<PageSourceFormat, typeof FileText> = {
  pdf: FileText,
  markdown: FileCode2,
  html: Globe,
  text: NotebookPen,
};

function SourcesPane({
  docs,
  loading,
  error,
}: {
  docs: PageSourceDoc[] | null;
  loading: boolean;
  error: string | null;
}) {
  const { t } = useI18n();
  const [active, setActive] = useState('');
  if (error) return <div role="alert" className="p-8 text-sm text-danger">{error}</div>;

  if (loading || docs === null) {
    return (
      <div className="flex h-full items-center justify-center gap-2 p-8 text-sm text-foreground-tertiary">
        <Loader2 className="h-4 w-4 animate-spin" /> {t('wiki.sources.loading')}
      </div>
    );
  }
  if (docs.length === 0) {
    return (
      <div className="p-8 text-sm text-foreground-tertiary">
        {t('wiki.sources.empty')}
      </div>
    );
  }

  const src = docs.find(d => d.id === active) ?? docs[0];
  const Icon = FORMAT_ICON[src.format];
  function label(doc: PageSourceDoc) {
    const site = doc.sourceUrl?.split('/')[2];
    return [...new Set([doc.title, site, doc.name].filter(Boolean))].join(' · ');
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-1 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <Icon className="h-4 w-4 shrink-0 text-accent" />
          <select aria-label={t('wiki.sources.choose')} value={src.id} onChange={e => setActive(e.target.value)}
            className="h-9 min-w-0 flex-1 truncate rounded-md border border-border bg-surface px-2 text-sm">
            {docs.map((doc, index) => <option key={doc.id} value={doc.id}>{index + 1}. {doc.added && doc.added + ' · '}{label(doc)}</option>)}
          </select>
        </div>
        {label(src).length > 14 && (
          <div className="max-h-[12dvh] overflow-auto break-all text-xs text-foreground-secondary">{label(src)}</div>
        )}
      </div>

      {/* source meta line */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle bg-surface px-4 py-2.5 text-xs text-foreground-tertiary">
        <span className="font-semibold uppercase tracking-wide text-foreground-secondary">
          {src.meta ?? src.format}
        </span>
        {src.truncated && (
          <>
            <span className="opacity-50">·</span>
            <span>{t('wiki.previewTruncated')}</span>
          </>
        )}
        <span className="ml-auto inline-flex flex-wrap items-center gap-3">
          {src.sourceUrl && (
            <a
              href={src.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
            >
              <ExternalLink className="h-3 w-3" /> {t('source.openOriginal')}
            </a>
          )}
        </span>
      </div>

      {/* document body */}
      <div key={src.id} className={cn('motion-content min-h-0 flex-1 overflow-auto overscroll-contain', src.format === 'pdf' ? 'bg-canvas' : 'bg-surface')}>
        <SourceBody source={src} />
      </div>
    </div>
  );
}

function SourceBody({ source }: { source: PageSourceDoc }) {
  // PDF/HTML 与首页一致：直接由浏览器加载完整原始文件（PDF 原生阅读器 / 沙箱 iframe）。
  const rawUrl = `/api/sources/${source.id}/raw`;

  if (source.format === 'pdf') {
    return (
      <iframe src={rawUrl} title={source.name} className="h-[80vh] w-full border-0 lg:h-full" />
    );
  }

  if (source.format === 'markdown') {
    return (
      <div className="mx-auto max-w-[66ch] break-words px-5 pb-[72px] pt-6 sm:px-7">
        <div className="font-prose text-[length:var(--wiki-body-font-size)] leading-[1.9] text-prose-body [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:border-prose-quote [&_blockquote]:pl-4 [&_code]:rounded-sm [&_code]:bg-prose-code-bg [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.875em] [&_h1]:mb-3 [&_h1]:mt-6 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:text-prose-heading [&_h2]:mb-2 [&_h2]:mt-5 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-prose-heading [&_li]:mb-1 [&_ol]:mb-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:mb-4 [&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-prose-code-bg [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-sm [&_strong]:font-semibold [&_strong]:text-prose-heading [&_ul]:mb-4 [&_ul]:list-disc [&_ul]:pl-6">
          {renderMarkdown(source.text ?? '')}
        </div>
      </div>
    );
  }

  if (source.format === 'html') {
    if (source.sourceUrl) {
      return (
        <UrlSourcePreview
          src={source.sourceUrl}
          title={source.name}
          readerText={source.text}
          readerTextTruncated={source.readerTextTruncated}
          className="h-[80vh] lg:h-full"
        />
      );
    }
    return (
      <HtmlSourceFrame
        src={rawUrl}
        title={source.name}
        safety={source.htmlSafety}
        className="h-[80vh] lg:h-full"
      />
    );
  }

  // text
  return (
    <pre className="m-0 max-w-[78ch] whitespace-pre-wrap break-words px-7 pb-[72px] pt-7 font-mono text-[13px] leading-[21px] text-prose-body">
      {source.text}
    </pre>
  );
}
