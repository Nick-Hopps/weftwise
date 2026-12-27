'use client';

import { useState, useEffect, useRef } from 'react';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Kbd } from '@/components/ui/kbd';
import { useApiFetch } from '@/lib/api-fetch';
import { parseSearchSnippet } from '@/lib/search-snippet';
import type { SearchExcerpt, SourceListEntry, WorkspaceSearchHit } from '@/lib/contracts';
import type { PaletteCommand } from '@/lib/command-items';

export function SearchMark({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  const start = needle ? text.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (start < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, start + needle.length)}</mark>
      {text.slice(start + needle.length)}
    </>
  );
}

export function Snippet({ text }: { text: string }) {
  return (
    <>
      {parseSearchSnippet(text).map(({ text, highlighted }, i) =>
        highlighted ? <mark key={i}>{text}</mark> : <span key={i}>{text}</span>,
      )}
    </>
  );
}

/** 每次键盘选中项变更时重建，仅补齐摘要之外的正文预览。 */
export function SearchPreview({
  hit,
  query,
  name,
  open,
  active,
}: {
  hit: WorkspaceSearchHit;
  query: string;
  name: string;
  open: (fresh: boolean) => void;
  active: boolean;
}) {
  const { page, snippet } = hit;
  const { t } = useI18n();
  const api = useApiFetch();
  const heading = useRef<HTMLDivElement>(null);
  const [passage, setPassage] = useState<SearchExcerpt>();
  const [failed, setFailed] = useState(false);
  const hasMatch = snippet.includes('<mark>');
  useEffect(() => {
    if (!active || hasMatch || passage || failed) return;
    const panel = heading.current?.closest('.search-preview');
    if (!panel) return;
    let disposed = false;
    let controller: AbortController | undefined;
    let timer: number | undefined;
    const cancel = () => {
      window.clearTimeout(timer);
      controller?.abort();
      controller = undefined;
    };
    const update = () => {
      if (disposed) return;
      // 横屏键盘也会收起预览。直接跟随面板的布局，避免重复维护宽高断点。
      if (getComputedStyle(panel).display === 'none') return cancel();
      if (controller) return;
      controller = new AbortController();
      const { signal } = controller;
      timer = window.setTimeout(async () => {
        try {
          const slug = page.slug.split('/').map(encodeURIComponent).join('/');
          const params = new URLSearchParams({ view: 'search-preview', subjectId: page.subjectId });
          const res = await api('/api/pages/' + slug + '?' + params, { signal });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const data: SearchExcerpt = await res.json();
          if (data.subjectId !== page.subjectId || data.slug !== page.slug) throw new Error('Page changed');
          if (!signal.aborted) setPassage(data);
        } catch {
          if (!signal.aborted) setFailed(true);
        }
      }, 110);
    };
    update();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(panel);
    if (!observer) window.addEventListener('resize', update);
    return () => {
      disposed = true;
      cancel();
      observer?.disconnect();
      if (!observer) window.removeEventListener('resize', update);
    };
  }, [active, api, hasMatch, page.slug, page.subjectId, passage, failed]);
  const summary = page.summary || (!hasMatch ? snippet : '');
  return (
    <>
      <div ref={heading} className="flex items-center gap-3">
        <span className="flex-1 truncate text-xs text-foreground-tertiary">
          {t('search.subject', { name })}
        </span>
        <IconButton
          aria-label={t('search.newTab')}
          title={t('search.newTab')}
          onClick={() => open(true)}
          size="sm"
        >
          <ArrowUpRight />
        </IconButton>
      </div>
      <h2 className="text-[23px] font-semibold leading-snug [overflow-wrap:anywhere]">
        <SearchMark text={page.title} query={query} />
      </h2>
      {summary && (
        <p className="font-prose text-[16px] leading-[1.85] text-prose-body [overflow-wrap:anywhere]">
          <SearchMark text={summary} query={query} />
        </p>
      )}
      {hasMatch && (
        <>
          <h3 className="text-sm font-semibold">{t('search.match')}</h3>
          <p className="font-prose text-[16px] leading-[1.85] text-prose-body [overflow-wrap:anywhere]">
            <Snippet text={snippet} />
          </p>
        </>
      )}
      {passage?.heading && (
        <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">
          <SearchMark text={passage.heading} query={query} />
        </h3>
      )}
      {passage?.excerpt && (
        <p className="font-prose text-[16px] leading-[1.85] text-prose-body [overflow-wrap:anywhere]">
          <SearchMark text={passage.excerpt} query={query} />
        </p>
      )}
      {failed && (
        <div className="flex items-center gap-3 text-xs text-foreground-secondary" role="alert">
          {t('search.previewError')}
          <Button
            intent="outline"
            size="sm"
            onClick={() => setFailed(false)}
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      {!failed && !hasMatch && !passage && (
        <div aria-label={t('common.loading')} className="h-14 shrink-0 animate-pulse rounded-md bg-subtle" />
      )}
      <Button className="shrink-0 self-start" intent="outline" onClick={() => open(false)}>
        {t('explore.open')}
        <ArrowRight className="h-4 w-4" aria-hidden />
      </Button>
    </>
  );
}

/** 来源项预览只读列表缓存的元数据，不请求页面或来源接口。 */
export function SourcePreview({ source, open }: { source: SourceListEntry; open: () => void }) {
  const { t } = useI18n();
  const title = source.title || source.filename;
  return (
    <>
      <span className="flex-1 truncate text-xs text-foreground-tertiary">{t('search.sources')}</span>
      <h2 className="text-[23px] font-semibold leading-snug [overflow-wrap:anywhere]">{title}</h2>
      <p className="text-sm font-medium text-foreground-secondary">{source.format}</p>
      {source.description && (
        <p className="font-prose text-[16px] leading-[1.85] text-prose-body [overflow-wrap:anywhere]">
          {source.description}
        </p>
      )}
      <Button className="shrink-0 self-start" intent="outline" onClick={open}>
        {t('search.openSource')}
        <ArrowRight className="h-4 w-4" aria-hidden />
      </Button>
    </>
  );
}

export function CommandPreview({ command }: { command: PaletteCommand }) {
  const { t } = useI18n();
  return (
    <>
      <span className="flex-1 truncate text-xs text-foreground-tertiary">{t('search.commands')}</span>
      <h2 className="text-[23px] font-semibold leading-snug [overflow-wrap:anywhere]">{command.title}</h2>
      <p className="text-[15px] leading-relaxed text-foreground-secondary [overflow-wrap:anywhere]">
        {command.description}
      </p>
      {command.shortcut && (
        <div className="flex items-center gap-2 text-xs text-foreground-tertiary">
          {t('search.shortcut')}
          <Kbd>{command.shortcut}</Kbd>
        </div>
      )}
    </>
  );
}
