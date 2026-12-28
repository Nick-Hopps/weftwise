'use client';

import { useState, useMemo, useLayoutEffect, useRef, memo, type ReactNode } from 'react';
import {
  FileCode2,
  FileText,
  Globe,
  NotebookPen,
  ExternalLink,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { PanelResizer } from '@/components/layout/panel-resizer';
import { IconButton } from '@/components/ui/icon-button';
import type { PageSourceDoc, PageSourceFormat } from '@/lib/contracts';
import { renderMarkdown } from '@/lib/markdown-client';
import { truncateForContext } from '@/lib/selection-text';
import { cn } from '@/lib/cn';
import { HtmlSourceFrame } from './html-source-frame';
import { UrlSourcePreview } from './url-source-preview';
import { findSourceRange, suggestedSource } from './source-position';

export function ComparisonColumns({
  expanded,
  source,
  children,
}: {
  expanded: boolean;
  source: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(0);
  const [ratio, setRatio] = useState(0.5);
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setSize(Math.round(el.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const width = Math.round(size * ratio);
  return (
    <div
      ref={ref}
      className="relative grid h-[calc(100dvh-var(--header-height))] min-h-0 grid-rows-1"
      style={{ gridTemplateColumns: 'minmax(0,1fr) ' + (width ? width + 'px' : '50%') }}
    >
      <div className="grid min-h-0 min-w-0 grid-rows-1" inert={expanded}>
        {children}
      </div>
      <div
        data-source-column=""
        data-ask-ai-ignore=""
        className={cn(
          'min-h-0 min-w-0 bg-surface',
          expanded ? 'absolute inset-0 z-20' : 'relative border-l border-border',
        )}
      >
        {!expanded && (
          <PanelResizer
            side="right"
            label={t('compare.resize')}
            active
            width={width}
            min={Math.round(size * 0.32)}
            max={Math.round(size * 0.68)}
            defaultWidth={Math.round(size * 0.5)}
            onChange={(value) =>
              setRatio(
                !size || value === Math.round(size * 0.5) ? 0.5 : Math.min(0.68, Math.max(0.32, value / size)),
              )
            }
            onDrag={() => {}}
          />
        )}
        {source}
      </div>
    </div>
  );
}

const FORMAT_ICON: Record<PageSourceFormat, typeof FileText> = {
  pdf: FileText,
  markdown: FileCode2,
  html: Globe,
  text: NotebookPen,
};

function label(doc: PageSourceDoc) {
  const site = doc.sourceUrl?.split('/')[2];
  return [...new Set([doc.title, site, doc.name].filter(Boolean))].join(' · ');
}

interface SourcePanelProps {
  docs: PageSourceDoc[] | null;
  loading: boolean;
  error: string | null;
  quote: string;
  expanded: boolean;
  close: () => void;
  retry: () => void;
  toggle?: () => void;
  onQuote: (doc: PageSourceDoc, text: string) => void;
  requestedSourceId?: string | null;
  requestNonce?: number;
}

export function SourcePanel({
  docs,
  loading,
  error,
  quote,
  expanded,
  close,
  retry,
  toggle,
  onQuote,
  requestedSourceId,
  requestNonce,
}: SourcePanelProps) {
  const { t } = useI18n();
  const [choice, setChoice] = useState<{ id: string; quote: string }>();
  const [zoom, setZoom] = useState(100);
  const [selected, setSelected] = useState('');
  const [found, setFound] = useState(false);
  const [reader, setReader] = useState<boolean>();
  const scroll = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const [appliedRequest, setAppliedRequest] = useState<number>();
  // 在提交子树前同步本次选择。等 effect 再切换会先挂载第一份资料的 iframe。
  // 只有文档就绪才消费本次请求，相同编号不覆盖随后的手动选择。
  if (requestNonce !== undefined && requestNonce !== appliedRequest && !loading && !error && docs?.length) {
    setAppliedRequest(requestNonce);
    if (requestedSourceId && docs.some(doc => doc.id === requestedSourceId)) {
      setReader(undefined);
      setChoice({ id: requestedSourceId, quote });
    }
  }
  const suggestion = useMemo(() => (docs && quote ? suggestedSource(docs, quote) : undefined), [docs, quote]);
  const src =
    !loading && !error && docs?.length
      ? (choice?.quote === quote && docs.find((d) => d.id === choice.id)) || suggestion || docs[0]
      : null;
  const Icon = src && FORMAT_ICON[src.format];
  const localReader = reader ?? !!(quote && src?.sourceUrl && src.text);
  const mode = src?.sourceUrl && localReader;
  const canSelect = src && (src.format === 'text' || src.format === 'markdown' || mode);
  const updateSelection = () => {
    const sel = document.getSelection();
    const content = scroll.current?.querySelector('[data-source-text]');
    setSelected(
      sel && !sel.isCollapsed && content?.contains(sel.anchorNode) && content.contains(sel.focusNode)
        ? truncateForContext(sel.toString().trim())
        : '',
    );
  };

  useLayoutEffect(() => {
    setSelected('');
    setFound(false);
    const host = scroll.current;
    if (!src || !host) return;
    const content = host.querySelector<HTMLElement>('[data-source-text]');
    const viewport = content?.closest<HTMLElement>('[role="tabpanel"]') ?? host;
    const key = JSON.stringify([src.id, mode, quote]);
    const saved = positions.current.get(key);
    const hit =
      quote && content && !src.truncated && !src.readerTextTruncated ? findSourceRange(content, quote) : null;
    if (saved !== undefined) viewport.scrollTop = saved;
    else if (hit?.getBoundingClientRect) {
      viewport.scrollTop +=
        hit.getBoundingClientRect().top - viewport.getBoundingClientRect().top - viewport.clientHeight * 0.32;
    } else viewport.scrollTop = 0;
    if (hit) {
      setFound(true);
      if (typeof Highlight !== 'undefined' && CSS.highlights)
        CSS.highlights.set('weftwise-source-hit', new Highlight(hit));
    }
    // 换成更短的文件后浏览器会先把 scrollTop 夹到 0，卸载时已经读不到旧位置。
    const remember = () => positions.current.set(key, viewport.scrollTop);
    remember();
    viewport.addEventListener('scroll', remember);
    return () => {
      viewport.removeEventListener('scroll', remember);
      if (hit && typeof Highlight !== 'undefined') CSS.highlights?.delete('weftwise-source-hit');
    };
  }, [src, mode, quote]);

  const expandLabel = t(expanded ? 'compare.restore' : 'compare.expand');
  return (
    <section
      aria-label={t('wiki.sources.heading')}
      className="source-panel flex h-full min-h-0 flex-col bg-surface font-sans"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
        {src && Icon && docs ? (
          <>
            <Icon aria-hidden className="mr-1 h-4 w-4 shrink-0 text-accent" />
            <select
              aria-label={t('wiki.sources.choose')}
              title={label(src)}
              value={src.id}
              onChange={(e) => {
                setReader(undefined);
                setChoice({ id: e.target.value, quote });
              }}
              className="focus-ring h-11 min-w-0 flex-1 truncate rounded-md border border-border bg-surface px-2 text-sm lg:h-9"
            >
              {docs.map((doc, index) => (
                <option key={doc.id} value={doc.id}>
                  {index + 1}. {label(doc)}
                  {doc.added && ' · ' + doc.added}
                </option>
              ))}
            </select>
          </>
        ) : (
          <h2 className="flex-1 text-sm font-medium">{t('wiki.sources.heading')}</h2>
        )}
        {toggle && (
          <IconButton aria-label={expandLabel} title={expandLabel} onClick={toggle}>
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
        )}
        <IconButton data-initial-focus aria-label={t('common.close')} title={t('common.close')} onClick={close}>
          <X />
        </IconButton>
      </div>
      {error ? (
        <div role="alert" className="space-y-3 p-8 text-sm text-danger">
          <p>{t('compare.failed')}</p>
          <button type="button" className="focus-ring text-link" onClick={retry}>
            {t('common.retry')}
          </button>
        </div>
      ) : loading || docs === null ? (
        <div
          role="status"
          className="flex flex-1 items-center justify-center gap-2 p-8 text-sm text-foreground-secondary"
        >
          <Loader2 className="h-4 w-4 animate-spin" /> {t('wiki.sources.loading')}
        </div>
      ) : !src ? (
        <p className="p-8 text-sm text-foreground-secondary">{t('wiki.sources.empty')}</p>
      ) : (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2 text-xs text-foreground-secondary">
            <span className="max-w-full truncate font-medium uppercase">{src.meta ?? src.format}</span>
            {src.truncated && <span>{t('wiki.previewTruncated')}</span>}
            {src.sourceUrl && (
              <a
                href={src.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="focus-ring ml-auto inline-flex items-center gap-1 text-link hover:underline"
              >
                <ExternalLink className="h-3 w-3" />
                {t('source.openOriginal')}
              </a>
            )}
            {canSelect && (
              <button
                type="button"
                disabled={!selected}
                title={selected || t('compare.pick')}
                className="focus-ring ml-auto inline-flex min-h-7 items-center gap-1.5 rounded-md bg-accent-subtle px-2 text-accent-strong disabled:bg-transparent disabled:text-foreground-tertiary"
                onClick={() => {
                  if (selected) {
                    onQuote(src, selected);
                    setSelected('');
                    document.getSelection()?.removeAllRanges();
                  }
                }}
              >
                <Sparkles aria-hidden className="h-3.5 w-3.5" />
                {t('compare.ask')}
              </button>
            )}
          </div>
          <div
            ref={scroll}
            data-source-scroll=""
            data-source-match={found || undefined}
            onPointerUp={updateSelection}
            onKeyUp={updateSelection}
            className="min-h-0 flex-1 overflow-auto overscroll-contain"
          >
            <div className="h-full" style={{ zoom: zoom / 100 }}>
              <SourceBody key={src.id} source={src} reader={localReader} onReader={setReader} />
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-border bg-surface px-3 py-1.5 text-xs text-foreground-secondary">
            <span role="status" className={found ? 'font-medium text-accent-strong' : undefined}>
              {t(found ? 'compare.found' : 'compare.file')}
            </span>
            <div className="ml-auto flex items-center">
              <IconButton
                aria-label={t('compare.less')}
                title={t('compare.less')}
                disabled={zoom <= 70}
                onClick={() => setZoom((z) => z - 10)}
              >
                <Minus />
              </IconButton>
              <button
                type="button"
                className="focus-ring h-8 w-12 rounded tabular-nums hover:bg-subtle"
                aria-label={t('compare.reset')}
                title={t('compare.reset')}
                onClick={() => setZoom(100)}
              >
                {zoom}%
              </button>
              <IconButton
                aria-label={t('compare.more')}
                title={t('compare.more')}
                disabled={zoom >= 170}
                onClick={() => setZoom((z) => z + 10)}
              >
                <Plus />
              </IconButton>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

export const SourceBody = memo(function SourceBody({
  source,
  reader,
  onReader,
}: {
  source: PageSourceDoc;
  reader: boolean;
  onReader: (value: boolean) => void;
}) {
  // PDF/HTML 与首页一致：直接由浏览器加载完整原始文件（PDF 原生阅读器 / 沙箱 iframe）。
  const { t } = useI18n();
  const rawUrl = `/api/sources/${source.id}/raw`;

  if (source.encodingError) {
    return <p role="alert" className="p-6 text-sm text-danger">{t('source.encodingError')}</p>;
  }

  if (source.format === 'pdf') {
    return <iframe src={rawUrl} title={source.name} className="h-full w-full border-0" />;
  }

  if (source.format === 'markdown') {
    return (
      <div data-source-text="" className="mx-auto max-w-[66ch] break-words px-5 pb-[72px] pt-6 sm:px-7">
        <div className="font-prose text-[length:var(--wiki-body-font-size)] leading-[var(--wiki-line-height)] text-prose-body [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:border-prose-quote [&_blockquote]:pl-4 [&_code]:rounded-sm [&_code]:bg-prose-code-bg [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.875em] [&_h1]:mb-3 [&_h1]:mt-6 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:text-prose-heading [&_h2]:mb-2 [&_h2]:mt-5 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-prose-heading [&_li]:mb-1 [&_ol]:mb-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:mb-4 [&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-prose-code-bg [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-sm [&_strong]:font-semibold [&_strong]:text-prose-heading [&_ul]:mb-4 [&_ul]:list-disc [&_ul]:pl-6">
          {renderMarkdown(source.text ?? '')}
        </div>
      </div>
    );
  }

  if (source.format === 'html') {
    if (source.sourceUrl) {
      return (
        <UrlSourcePreview
          reader={reader}
          onReader={onReader}
          src={source.sourceUrl}
          title={source.name}
          readerText={source.text}
          readerTextTruncated={source.readerTextTruncated}
          className="h-full"
        />
      );
    }
    return <HtmlSourceFrame src={rawUrl} title={source.name} safety={source.htmlSafety} className="h-full" />;
  }

  // text
  return (
    <pre
      data-source-text=""
      className="m-0 max-w-[78ch] whitespace-pre-wrap break-words px-7 pb-[72px] pt-7 font-prose text-[17px] leading-[1.85] text-prose-body"
    >
      {source.text}
    </pre>
  );
});
