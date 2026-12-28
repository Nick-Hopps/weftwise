'use client';

import { isPlainEscape } from '@/lib/keyboard';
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
import { Columns2, History, Link2, Loader2, X } from 'lucide-react';
import { ReadingFooter } from './reading-footer';
import { ReadingConnections } from './reading-connections';
import { QuizMasteryContext } from './quiz-block';
import PageRenderer from './page-renderer';
import { ComparisonColumns, SourcePanel } from './source-comparison';
import { useUIStore } from '@/stores/ui-store';
import { OverlayPortal, useOverlayMotion } from '@/components/ui/overlay-portal';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { IconButton } from '@/components/ui/icon-button';
import { carryReadingPosition } from './editor-state';
import { capturePosition } from './reading-position';
import { PageActions } from './page-actions';
import { SelectionAskButton } from './selection-ask-button';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { ExplainCardControls } from './explain-card';
import { ExplainCardsLayer } from './explain-cards-layer';
import { PageNotesList } from './page-notes-list';
import { HighlightsLayer } from './highlights-layer';
import { useMatchesMobile } from '@/hooks/use-matches-mobile';
import { useExplainCards } from '@/hooks/use-explain-cards';
import { usePageHighlights } from '@/hooks/use-highlights';
import { ReadingProgress } from './reading-progress';
import { usePageReadBeacon } from './use-page-read-beacon';
import { ArticleToc } from './article-toc';
import { SectionLabel } from '@/components/ui/panel';
import { useApiFetch } from '@/lib/api-fetch';
import { findScrollContainer, firstBlockBelow, restoreViewportTop, viewportTopWithin } from '@/lib/scroll-anchor';
import { extractArticleToc, type ArticleTocHeading } from '@/lib/article-toc';
import type { PageSourceDoc, ReadingConnectionsData, ReadingFooterData, ReadingScope } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';
import { usePageMastery } from '@/hooks/use-page-mastery';

interface BacklinkItem {
  key: string;
  href: string;
  title: string;
}

interface WikiReadingViewProps {
  content: string;
  rawContent?: string;
  headings?: ArticleTocHeading[];
  slug: string;
  title: string;
  tags: string[];
  sources?: string[];
  created: string;
  updated: string;
  titleSlugMap: Record<string, string>;
  slugTitles?: Record<string, string>;
  editHref: string;
  subjectSlug: string;
  backlinks: BacklinkItem[];
  connections?: ReadingConnectionsData;
  reading?: ReadingScope;
  sourceVersion?: string;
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
  const { backlinks, connections, headings, reading, footer, sourceCount, sourceVersion, editHref, ...rendererProps } = props;
  const { slug } = rendererProps;
  const apiFetch = useApiFetch();
  const articleRef = useRef<HTMLDivElement>(null);
  const dock = useReadingDock();

  const [splitPreference, setSplit] = useState<boolean | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [quote, setQuote] = useState('');
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ key: string; docs: PageSourceDoc[] | null; error: string | null }>();
  const ask = useUIStore((s) => s.askAboutSelection);
  const { t } = useI18n();
  const canSplit = sourceCount > 0;
  const split = canSplit ? splitPreference : false;
  const showSplit = split === true;
  const isMobile = useMatchesMobile();
  const scrollInColumn = showSplit && !isMobile;
  const covered = showSplit && (isMobile || expanded);
  const reportReader = useContext(ReaderLayoutContext);
  useLayoutEffect(() => {
    reportReader({ slug, subjectSlug: props.subjectSlug, subjectId: reading?.subjectId, comparing: scrollInColumn });
    return () => reportReader(null);
  }, [reportReader, slug, props.subjectSlug, reading?.subjectId, scrollInColumn]);
  const layoutAnchor = useRef<{ start: string; top: number } | null>(null);
  const changeSplit = useCallback(
    (next: boolean) => {
      const root = articleRef.current;
      if (root && !isMobile) {
        const container = scrollInColumn ? root : findScrollContainer(root);
        if (container && container.scrollTop > 0) {
          const inset = readingInset(root);
          const top = container.getBoundingClientRect().top + inset;
          const block = firstBlockBelow(
            root.querySelectorAll<HTMLElement>('[data-md-block-start]'), top + 32,
          );
          if (block)
            layoutAnchor.current = {
              start: block.dataset.mdBlockStart!,
              top: viewportTopWithin(container, block) - inset,
            };
        }
      }
      if (!next) {
        setQuote('');
        setExpanded(false);
      }
      setSplit(next);
    },
    [isMobile, scrollInColumn],
  );
  const closeSources = useCallback(() => changeSplit(false), [changeSplit]);
  const onNavigate = dock?.slots?.onNavigate;
  const openSource = useCallback(
    (sourceId: string) => {
      if (!canSplit) return;
      setSourceRequest((previous) => ({ id: sourceId, nonce: (previous?.nonce ?? 0) + 1 }));
      setQuote('');
      if (!showSplit) changeSplit(true);
      onNavigate?.();
    },
    [canSplit, showSplit, changeSplit, onNavigate],
  );
  const setOpenSource = dock?.setOpenSource;
  useEffect(() => {
    // 停靠栏跨页常驻。重复派发相同的空值会让 React 在跳过渲染时保留待处理更新。
    if (!canSplit || !setOpenSource) return;
    setOpenSource(() => openSource);
    return () => setOpenSource(null);
  }, [setOpenSource, canSplit, openSource]);
  // 临时单栏可能仍带着上一篇的滚动偏移，不能用它补偿第一帧分栏。
  const layoutReady = split !== null;
  const bindArticle = useReadingResizeAnchor(articleRef, scrollInColumn, props.content, layoutAnchor, layoutReady);
  useEffect(() => {
    if (!scrollInColumn) return;
    const escape = (e: KeyboardEvent) => {
      if (!isPlainEscape(e) || hasWorkspaceOverlay())
        return;
      e.preventDefault();
      if (expanded) setExpanded(false);
      else closeSources();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [scrollInColumn, closeSources, expanded]);

  // 仅有来源时在 hydration 后读取，来源消失时清空内存值，保留本机偏好。
  useEffect(() => {
    if (!canSplit) {
      setSplit(null);
      return;
    }
    try {
      setSplit(window.localStorage.getItem(SPLIT_KEY) === '1');
    } catch {
      setSplit(false);
    }
  }, [canSplit]);

  useEffect(() => {
    if (split === null || !canSplit) return;
    try {
      window.localStorage.setItem(SPLIT_KEY, split ? '1' : '0');
    } catch {
      // 不支持本机存储时仍可临时切换。
    }
  }, [split, canSplit]);

  const subject = useCurrentSubject();
  const canAnnotate = Boolean(
    subject.id && subject.slug === props.subjectSlug && (!reading || subject.id === reading.subjectId),
  );
  // 禁用查询仍会读取同键缓存。按服务端页面身份关联历史，避免切主题期间串显同名页证据。
  const mastery = usePageMastery(reading?.subjectId, slug, canAnnotate && Boolean(reading));
  const key = JSON.stringify([props.subjectSlug, slug, reading?.subjectId, reading?.bodyVersion, attempt]);
  const ready = !reading || canAnnotate;
  const current = ready && result?.key === key ? result : undefined;
  const [detachedCards, setDetachedCards] = useState<ReadonlySet<string>>(new Set());
  const [sourceRequest, setSourceRequest] = useState<{ id: string; nonce: number } | null>(null);
  const onDetachedChange = useCallback((ids: string[]) => {
    setDetachedCards((current) => {
      if (current.size === ids.length && ids.every((id) => current.has(id))) return current;
      return new Set(ids);
    });
  }, []);
  useLayoutEffect(() => {
    setQuote('');
    setExpanded(false);
    setDetachedCards(new Set());
    setSourceRequest(null);
  }, [props.subjectSlug, slug]);
  // 恢复上次对照时，工作区可能还处于另一个主题。先核对身份再取文件。
  useEffect(() => {
    if (!showSplit || !ready || current) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const res = await apiFetch(`/api/sources?slug=${encodeURIComponent(slug)}`, { signal });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { sources: PageSourceDoc[] };
        if (!signal.aborted) setResult({ key, docs: data.sources ?? [], error: null });
      } catch (err) {
        if (!signal.aborted) setResult({ key, docs: null, error: String(err) });
      }
    })();
    return () => controller.abort();
  }, [showSplit, ready, current, key, apiFetch, slug]);
  const session = useReadingSession({
    articleRef,
    inColumn: scrollInColumn,
    covered,
    slug,
    content: props.content,
    // 等首个真实滚动区确定后再消费历史、章节、编辑移交和搜索目标。
    reading: layoutReady ? reading : undefined,
  });
  const tracking = reading && canAnnotate && subject.id === reading.subjectId;
  const explainCards = useExplainCards(slug, props.subjectSlug);
  const pageHighlights = usePageHighlights(canAnnotate ? slug : null);
  const notesCount = pageHighlights.highlights.length + explainCards.cards.length;
  const setNotesCount = dock?.setNotesCount;
  useEffect(() => {
    if (notesCount > 0) setNotesCount?.(notesCount);
  }, [setNotesCount, notesCount]);
  // 只在最后一条批注消失或页面退出时清零，正数之间变化不插入一次 0。
  const hasNotes = notesCount > 0;
  useEffect(() => {
    if (hasNotes && setNotesCount) return () => setNotesCount(0);
  }, [setNotesCount, hasNotes]);
  const [failure, setFailure] = useState<string | null>(null);
  const [retainedCard, setRetainedCard] = useState<string | null>(null);
  const notice = failure || (retainedCard && t('explainCard.mergeRetained'));
  useEffect(() => {
    setFailure(null);
    setRetainedCard(null);
  }, [props.subjectSlug, slug]);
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
        const retained = await explainCards.mergeCard(id);
        setRetainedCard((current) => (retained ? id : current === id ? null : current));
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
  const tocHeadings = useMemo(
    () => headings ?? extractArticleToc(props.content, props.slugTitles),
    [headings, props.content, props.slugTitles],
  );
  // memo 化：renderMarkdown 的 useMemo 依赖它，每次渲染新建对象会让整篇正文重渲。
  const interactive = useMemo(
    () => ({
      pageSlug: slug,
      subjectSlug: props.subjectSlug,
    }),
    [slug, props.subjectSlug],
  );
  const quizMastery = useMemo(
    () => ({ previousGrades: mastery.previousGrades, onRecorded: mastery.invalidate }),
    [mastery.previousGrades, mastery.invalidate],
  );

  // D5 读完埋点。挂一次即可——下面 split / 普通两个 return 分支互斥，
  // ReadingProgress 各渲染一次是因为它是 JSX 节点，hook 不能跟着分支走。
  usePageReadBeacon({
    containerRef: articleRef,
    useContainerScroll: scrollInColumn,
    covered: covered || !!session.comparing,
    slug,
    subjectSlug: props.subjectSlug,
  });

  const expandedNotes = explainCards.cards.filter(
    (card) => card.status !== 'generating' && !card.collapsed,
  ).length;
  const showPaperControls = expandedNotes >= 2 || !dock?.slots || !!dock.slots.onNavigate;
  const actions = (
    <PageActions
      editHref={editHref}
      onEdit={() => {
        const root = articleRef.current;
        const scroll = scrollInColumn ? root : document.getElementById('main-content');
        if (root && scroll && reading && canAnnotate)
          carryReadingPosition('editor', reading.subjectId, slug, capturePosition(root, scroll, props.content));
      }}
      sourceCount={sourceCount}
      splitOn={showSplit}
      onToggleSplit={() => changeSplit(!showSplit)}
    />
  );

  const article = (
    <div className="wiki-reading-layout">
      <ArticleToc
        managedAnchor={!!reading}
        headings={tocHeadings}
        containerRef={articleRef}
        useContainerScroll={scrollInColumn}
      />
      <div className="wiki-reading-body min-w-0">
        <QuizMasteryContext.Provider value={quizMastery}>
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
                  <ReadingUpdates
                    key={reading.bodyVersion}
                    reading={reading}
                    session={session}
                    slug={slug}
                    title={props.title}
                  />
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
                {showPaperControls && (
                  <ExplainCardControls cards={explainCards.cards} onCollapseAll={explainCards.collapseAll} />
                )}
              </>
            }
          />
        </QuizMasteryContext.Provider>
        {footer ? (
          <ReadingFooter data={footer} subjectSlug={props.subjectSlug} />
        ) : (
          <Backlinks backlinks={backlinks} />
        )}
      </div>
    </div>
  );

  const sources = (
    <SourcePanel
      key={key}
      requestedSourceId={sourceRequest?.id}
      requestNonce={sourceRequest?.nonce}
      docs={current?.docs ?? null}
      loading={!current}
      error={current?.error ?? null}
      quote={quote}
      expanded={expanded}
      close={closeSources}
      retry={() => retry((count) => count + 1)}
      toggle={isMobile ? undefined : () => setExpanded((value) => !value)}
      onQuote={(doc, text) => {
        if (!canAnnotate) return;
        if (isMobile) closeSources();
        ask({ section: null, text, source: { id: doc.id, title: doc.title || doc.name } });
      }}
    />
  );

  const preparing = explainCards.generating && !explainCards.streaming;
  const annotations = (
    <>
      {canAnnotate &&
        dock?.notesSlot &&
        createPortal(
          <PageNotesList
            highlights={pageHighlights.highlights}
            cards={explainCards.cards}
            detachedIds={detachedCards}
            body={props.content}
            containerRef={articleRef}
            onCollapseAll={explainCards.collapseAll}
            onExpandCard={(id) => explainCards.patchCard(id, { collapsed: false })}
            onNavigate={dock.slots?.onNavigate ? () => dock.slots?.onNavigate?.() : undefined}
          />,
          dock.notesSlot,
        )}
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
        key={`selection:${sourceVersion}`}
        sourceVersion={sourceVersion}
        containerRef={articleRef}
        onCompare={
          canSplit && canAnnotate
            ? (text) => {
                setQuote(text);
                if (!showSplit) changeSplit(true);
              }
            : undefined
        }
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
        sourceVersion={sourceVersion}
        explaining={explainCards.generating}
        onExplain={
          canAnnotate
            ? (selection) => {
                setFailure(null);
                void explainCards.explainSelection(selection).catch(() => setFailure(t('explainCard.failed')));
              }
            : undefined
        }
        onRecolor={(id, color) => saveHighlight(pageHighlights.recolorHighlight(id, color))}
        onRemove={(id) => saveHighlight(pageHighlights.removeHighlight(id))}
      />
      {tracking && !notice && !preparing && (
        <ReadingFeedback key={`feedback:${reading.bodyVersion}`} session={session} refresh={() => router.refresh()} />
      )}
      {(notice || preparing) && (
        <div
          role={preparing ? 'status' : 'alert'}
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
              {notice}
              <IconButton
                aria-label={t('common.close')}
                onClick={() => (failure ? setFailure(null) : setRetainedCard(null))}
              >
                <X />
              </IconButton>
            </>
          )}
        </div>
      )}
    </>
  );

  // 批注自身不随对照布局卸载。只将已有挂载点移到新的正文，保留本页的草稿与冲突提示。
  return (
    <>
      {scrollInColumn ? (
        <ComparisonColumns expanded={expanded} source={sources}>
          <div ref={bindArticle} className="wiki-reading-container relative min-w-0 overflow-y-auto">
            <ReadingProgress containerRef={articleRef} useContainerScroll />
            {article}
            {annotations}
          </div>
        </ComparisonColumns>
      ) : (
        <div ref={bindArticle} className="wiki-reading-container relative flex min-h-full flex-col">
          <OverlayPortal>{showSplit && <SourceDrawer close={closeSources}>{sources}</SourceDrawer>}</OverlayPortal>
          <ReadingProgress containerRef={articleRef} />
          {article}
          {annotations}
        </div>
      )}
      <ExplainCardsLayer
        key={JSON.stringify([subject.id, props.subjectSlug, slug])}
        inColumn={scrollInColumn}
        containerRef={articleRef}
        body={props.content}
        cards={explainCards.cards}
        streaming={explainCards.streaming}
        stoppedId={explainCards.stoppedId}
        onRetry={explainCards.generating ? undefined : explainCards.retryCard}
        onStop={explainCards.stop}
        onPatch={explainCards.patchCard}
        onRemove={async (id) => {
          await explainCards.removeCard(id);
          setRetainedCard((current) => (current === id ? null : current));
        }}
        onMerge={mergeCardAndRefresh}
        onDetachedChange={onDetachedChange}
      />
    </>
  );
}

function SourceDrawer({ close, children }: { close: () => void; children: React.ReactNode }) {
  const { t } = useI18n();
  const motion = useOverlayMotion();
  const ref = useDialogFocus(!motion?.inert, true, close);
  return (
    <div
      {...motion}
      data-motion="drawer-right"
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={t('wiki.sources.heading')}
      className="fixed inset-0 z-sheet flex justify-end bg-overlay/40"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="h-full min-w-0 w-full max-w-xl shadow-lg">{children}</div>
    </div>
  );
}

function Backlinks({ backlinks }: { backlinks: BacklinkItem[] }) {
  const { t } = useI18n();
  if (backlinks.length === 0) return null;
  return (
    <div className="mx-auto w-full max-w-[var(--reading-max-width)] pb-14" data-reading-footer="">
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
