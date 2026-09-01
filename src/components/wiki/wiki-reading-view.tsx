'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  FileCode2,
  FileText,
  Globe,
  ExternalLink,
  Link2,
  Loader2,
  NotebookPen,
  Sparkles,
} from 'lucide-react';
import PageRenderer from './page-renderer';
import { HtmlSourceFrame } from './html-source-frame';
import { UrlSourcePreview } from './url-source-preview';
import { LensFeedback } from './lens-feedback';
import { PageActions, ReshapeStatus, type ReshapeState } from './page-actions';
import { SelectionAskButton } from './selection-ask-button';
import { ExplainCardsLayer } from './explain-cards-layer';
import { useExplainCards } from '@/hooks/use-explain-cards';
import { ReadingProgress } from './reading-progress';
import { usePageReadBeacon } from './use-page-read-beacon';
import { ArticleToc } from './article-toc';
import { SectionLabel } from '@/components/ui/panel';
import { useApiFetch } from '@/lib/api-fetch';
import { useLens } from '@/hooks/use-lens';
import { renderMarkdown } from '@/lib/markdown-client';
import { cn } from '@/lib/cn';
import { extractArticleToc } from '@/lib/article-toc';
import {
  readPageViewPreference,
  writePageViewPreference,
  type PageViewPreference,
} from '@/lib/page-view-preference';
import type { PageSourceDoc, PageSourceFormat } from '@/lib/contracts';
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
  /** How many ingested source documents back this page (drives the toggle). */
  sourceCount: number;
}

const SPLIT_KEY = 'wiki:split';

export default function WikiReadingView(props: WikiReadingViewProps) {
  const { backlinks, sourceCount, editHref, ...rendererProps } = props;
  const { slug } = rendererProps;
  const apiFetch = useApiFetch();
  const articleRef = useRef<HTMLDivElement>(null);

  const [split, setSplit] = useState(false);
  const [docs, setDocs] = useState<PageSourceDoc[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewPreference, setViewPreference] = useState<PageViewPreference>('reshape');

  const canSplit = sourceCount > 0;
  const showSplit = split && canSplit;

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

  // Drop cached sources and restore this page's canonical/reshape preference.
  useEffect(() => {
    setDocs(null);
    setError(null);
    setViewPreference(readPageViewPreference(window.localStorage, props.subjectSlug, slug));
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
  }, [showSplit, docs, slug]);

  const lens = useLens(props.subjectSlug, slug);
  // 深入解释卡片（P2）：锚点绑定 canonical 正文，仅原文视图展示与触发。
  const explainCards = useExplainCards(slug);
  const router = useRouter();
  const mergeCardAndRefresh = useCallback(
    async (id: string) => {
      await explainCards.mergeCard(id); // 失败由卡片组件的 run() 捕获展示
      router.refresh(); // 正文已在服务端变更，刷新 RSC 拿到并入后的内容
    },
    [explainCards.mergeCard, router], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // 生成入口的 promise 不能裸挂（评审 I-2）：prepare 400/网络失败要么有 failed 卡片
  // 兜底（invalidate 已在 hook finally 里），要么至少不产生 unhandled rejection。
  const explainSelectionSafe = useCallback(
    (selection: Parameters<typeof explainCards.explainSelection>[0]) => {
      void explainCards.explainSelection(selection).catch((err) => {
        console.error('[explain-card] generation failed:', err);
      });
    },
    [explainCards.explainSelection], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const reshaped = lens.data?.renderedMd;
  const reshapeUsable = reshaped != null && lens.data?.source !== 'canonical';
  const showOriginal = viewPreference === 'canonical';
  const usingReshaped = reshapeUsable && viewPreference === 'reshape';
  const displayContent = usingReshaped ? reshaped : props.content;
  const tocHeadings = useMemo(() => extractArticleToc(displayContent), [displayContent]);
  // memo 化：renderMarkdown 的 useMemo 依赖它，每次渲染新建对象会让整篇正文重渲。
  //
  // `assumedKnown` **只在展示重塑版时带**——canonical 没有「跳过解释」这回事，
  // 在原文上挂纠错入口就是误导（那些概念本来就展开讲了）。
  const assumedKnown = usingReshaped ? lens.data?.assumedKnown : undefined;
  const interactive = useMemo(
    () => ({ pageSlug: slug, subjectSlug: props.subjectSlug, assumedKnown }),
    [slug, props.subjectSlug, assumedKnown],
  );

  // D5 读完埋点。挂一次即可——下面 split / 普通两个 return 分支互斥，
  // ReadingProgress 各渲染一次是因为它是 JSX 节点，hook 不能跟着分支走。
  usePageReadBeacon({
    containerRef: articleRef,
    useContainerScroll: showSplit,
    slug,
    subjectSlug: props.subjectSlug,
  });

  const reshapeState: ReshapeState = lens.state === 'ready'
    ? 'reshaped'
    : lens.state;

  const actions = (
    <PageActions
      editHref={editHref}
      sourceCount={sourceCount}
      splitOn={showSplit}
      onToggleSplit={() => setSplit((s) => !s)}
      reshapeState={reshapeState}
      onRequestReshape={() => {
        setViewPreference('reshape');
        writePageViewPreference(window.localStorage, props.subjectSlug, slug, 'reshape');
        void lens.request();
      }}
    />
  );

  const headerExtra =
    reshapeState === 'idle' ? null : (
      <ReshapeStatus
        state={reshapeState}
        showOriginal={showOriginal}
        stale={lens.data?.stale ?? false}
        onToggle={() => {
          const next = showOriginal ? 'reshape' : 'canonical';
          setViewPreference(next);
          writePageViewPreference(window.localStorage, props.subjectSlug, slug, next);
          // A7 的归因需求已由 `viewedSource`（随 self-report 证据落 detail_json）覆盖。
          // 不再单独记 `view_original`——证据枚举里没有它，也没有任何消费者，
          // 那正是本设计开篇要修的「声明了信号却没有第二个消费者」。
        }}
        onRefresh={() => void lens.refresh()}
        onCancel={lens.cancel}
      />
    );

  const article = (
    <div className="wiki-reading-layout">
      <ArticleToc
        headings={tocHeadings}
        containerRef={articleRef}
        useContainerScroll={showSplit}
      />
      <div className="wiki-reading-body min-w-0">
        <PageRenderer
          {...rendererProps}
          // 全应用**唯一**构造 interactive 的地方：只有这里知道「当前语境是阅读」。
          // 换成 PageRenderer 自己拼，编辑器预览会立刻长出判分按钮（决策 9）。
          interactive={interactive}
          content={displayContent}
          actions={actions}
          headerExtra={headerExtra}
        />
        <Backlinks backlinks={backlinks} />
        {/* A1：只在**确实在看重塑版**时才征询反馈。此前无条件渲染——
            读者看的可能是 canonical 原文，点「太难」评价的是原文，
            却被写进重塑画像。 */}
        {usingReshaped && <LensFeedback slug={slug} viewedSource="reshape" />}
      </div>
    </div>
  );

  if (showSplit) {
    return (
      <div className="flex flex-col lg:h-[calc(100vh-var(--header-height))]">
        <div className="grid grid-cols-1 lg:grid-cols-2 lg:flex-1 lg:min-h-0">
          <div ref={articleRef} className="wiki-reading-container min-w-0 lg:overflow-y-auto">
            <ReadingProgress containerRef={articleRef} useContainerScroll />
            {article}
            <SelectionAskButton
              containerRef={articleRef}
              sourceKind={usingReshaped ? 'reshape' : 'canonical'}
              onExplain={usingReshaped ? undefined : explainSelectionSafe}
            />
            {!usingReshaped && (
              <ExplainCardsLayer
                containerRef={articleRef}
                body={props.content}
                cards={explainCards.cards}
                streaming={explainCards.streaming}
                onPatch={explainCards.patchCard}
                onRemove={explainCards.removeCard}
                onMerge={mergeCardAndRefresh}
              />
            )}
          </div>
          <div className="min-w-0 border-t border-border bg-canvas lg:border-l lg:border-t-0 lg:min-h-0 lg:overflow-hidden">
            <SourcesPane docs={docs} loading={loading} error={error} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={articleRef} className="wiki-reading-container flex min-h-full flex-col">
      <ReadingProgress containerRef={articleRef} />
      {article}
      <SelectionAskButton
        containerRef={articleRef}
        sourceKind={usingReshaped ? 'reshape' : 'canonical'}
        onExplain={usingReshaped ? undefined : explainSelectionSafe}
      />
      {!usingReshaped && (
        <ExplainCardsLayer
          containerRef={articleRef}
          body={props.content}
          cards={explainCards.cards}
          streaming={explainCards.streaming}
          onPatch={explainCards.patchCard}
          onRemove={explainCards.removeCard}
          onMerge={mergeCardAndRefresh}
        />
      )}
    </div>
  );
}

function Backlinks({ backlinks }: { backlinks: BacklinkItem[] }) {
  const { t } = useI18n();
  if (backlinks.length === 0) return null;
  return (
    <div className="mx-auto w-full max-w-[var(--reading-max-width)] px-5 pb-14 sm:px-8">
      <div className="border-t border-border-subtle pt-7">
        <SectionLabel className="mb-2 flex items-center gap-1.5">
          <Link2 className="h-3 w-3" />
          {t('wiki.linkedFrom')}
        </SectionLabel>
        <ul className="divide-y divide-border-subtle border-y border-border-subtle">
          {backlinks.map((bl) => (
            <li key={bl.key}>
              <Link
                href={bl.href}
                className="flex min-h-10 w-full items-center gap-2 px-1 py-2 text-sm font-medium text-foreground-secondary transition-colors hover:bg-subtle hover:px-2 hover:text-accent-strong focus-ring"
              >
                <Link2 className="h-3.5 w-3.5 text-foreground-tertiary" aria-hidden />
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
  const [active, setActive] = useState(0);

  if (loading || docs === null) {
    return (
      <div className="flex h-full items-center justify-center gap-2 p-8 text-sm text-foreground-tertiary">
        <Loader2 className="h-4 w-4 animate-spin" /> {t('wiki.sources.loading')}
      </div>
    );
  }
  if (error) {
    return <div className="p-8 text-sm text-danger">{error}</div>;
  }
  if (docs.length === 0) {
    return (
      <div className="p-8 text-sm text-foreground-tertiary">
        {t('wiki.sources.empty')}
      </div>
    );
  }

  const i = Math.min(active, docs.length - 1);
  const src = docs[i];

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* file tab strip — 横向可滚动，但隐藏滚动条且不允许纵向溢出（保证 tab 全高） */}
      <div className="flex shrink-0 items-stretch overflow-x-auto overflow-y-hidden scrollbar-none border-b border-border bg-surface">
        {docs.map((s, idx) => {
          const on = idx === i;
          const Icon = FORMAT_ICON[s.format];
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setActive(idx)}
              title={s.name}
              className={cn(
                '-mb-px inline-flex h-[38px] items-center gap-1.5 whitespace-nowrap border-r border-border px-3.5 font-mono text-xs transition-colors',
                on
                  ? 'border-b-2 border-b-accent bg-canvas font-medium text-foreground'
                  : 'border-b-2 border-b-transparent text-foreground-tertiary hover:text-foreground-secondary',
              )}
            >
              <Icon className={cn('h-3.5 w-3.5 shrink-0', on ? 'opacity-100' : 'opacity-70')} />
              {s.name}
            </button>
          );
        })}
      </div>

      {/* source meta line */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle bg-surface px-4 py-[7px] text-[11.5px] text-foreground-tertiary">
        <span className="font-semibold uppercase tracking-wide text-foreground-secondary">
          {src.meta ?? src.format}
        </span>
        {src.truncated && (
          <>
            <span className="opacity-50">·</span>
            <span>{t('wiki.previewTruncated')}</span>
          </>
        )}
        <span className="ml-auto inline-flex items-center gap-3">
          {src.added && (
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-3 w-3 text-accent" />
              {t('wiki.sources.ingested', { date: src.added })}
            </span>
          )}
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
      <div className={cn('min-h-0 flex-1 lg:overflow-y-auto', src.format === 'pdf' ? 'bg-canvas' : 'bg-surface')}>
        <SourceBody key={src.id} source={src} />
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
      <div className="mx-auto max-w-[62ch] px-7 pb-[72px] pt-7">
        <div className="font-prose text-md text-prose-body [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:border-prose-quote [&_blockquote]:pl-4 [&_code]:rounded-sm [&_code]:bg-prose-code-bg [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.875em] [&_h1]:mb-3 [&_h1]:mt-6 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:text-prose-heading [&_h2]:mb-2 [&_h2]:mt-5 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-prose-heading [&_li]:mb-1 [&_ol]:mb-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:mb-4 [&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-prose-code-bg [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-sm [&_strong]:font-semibold [&_strong]:text-prose-heading [&_ul]:mb-4 [&_ul]:list-disc [&_ul]:pl-6">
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
