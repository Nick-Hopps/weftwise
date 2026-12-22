'use client';
import { createElement, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Bookmark, Check, Info, Loader2, Network } from 'lucide-react';
import type { IngestPreview, IngestPreviewPage } from '@/lib/contracts';
import { apiFetch } from '@/lib/api-fetch';
import { useI18n } from '@/components/i18n-provider';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { withSubjectParam } from '@/lib/subject-nav';
import { renderMarkdown } from '@/lib/markdown-client';
import { proseClassName } from '@/components/wiki/page-renderer';
import type { MessageKey } from '@/lib/i18n/messages';

// 兼容仅启用 Bearer 的部署，密钥不放进 URL。调用方只传校验过的站内地址。
function AuthorizedImage({ src, alt }: { src: string; alt: string }) {
  const [objectUrl, setObjectUrl] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let local: string | undefined;
    void apiFetch(src, { signal: controller.signal, cache: 'no-store', redirect: 'error' })
      .then(async (response) => {
        if (!response.ok) return;
        const blob = await response.blob();
        if (controller.signal.aborted || !blob.type.startsWith('image/')) return;
        local = URL.createObjectURL(blob);
        setObjectUrl(local);
      })
      .catch(() => {
        /* 取消或加载失败保留文字说明。 */
      });
    return () => {
      controller.abort();
      if (local) URL.revokeObjectURL(local);
    };
  }, [src]);
  return objectUrl ? createElement('img', { src: objectUrl, alt }) : alt;
}

export function pageHref(slug: string, subject: string) {
  return withSubjectParam('/wiki/' + slug, subject);
}
export function SourceExcerpts({ sources }: { sources: IngestPreview['sources'] }) {
  const { t } = useI18n();
  return (
    <div className="space-y-3">
      {sources.length ? (
        sources.map((src, i) => (
          <section className="rounded-lg border border-border bg-canvas p-4" key={i}>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-foreground-secondary">
              <b className="min-w-0 break-all">{src.name}</b>
              {t(src.matched ? 'studio.matched' : 'studio.early')}
              {src.url && (
                <a
                  className="inline-flex items-center text-accent-strong"
                  href={src.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('studio.open')}
                  <ArrowUpRight size={14} />
                </a>
              )}
            </div>
            <div className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-sm leading-7">
              {src.text || t('studio.missing')}
            </div>
          </section>
        ))
      ) : (
        <p className="text-sm text-foreground-secondary">{t('studio.missing')}</p>
      )}
    </div>
  );
}

function PaperSkeleton() {
  const { t } = useI18n();
  return (
    <div data-ingest-skeleton role="status" aria-label={t('common.loading')} className="space-y-3 py-1">
      {['w-1/3', 'w-full', 'w-11/12', 'w-2/3'].map((width) => (
        <div key={width} className={cn('h-3 animate-pulse rounded bg-subtle motion-reduce:animate-none', width)} />
      ))}
    </div>
  );
}

function Connections({ links, title }: { links: IngestPreview['links']; title: string }) {
  const { t } = useI18n();
  if (!links.length) return <p className="text-foreground-secondary">{t('studio.emptyLinks')}</p>;
  return (
    <section className="space-y-3">
      <h3 className="text-sm text-foreground-secondary">
        {t('studio.outgoing')} · {links.length}
      </h3>
      <div className="flex flex-col items-center gap-4 rounded-lg bg-canvas p-4 sm:flex-row">
        <div className="flex min-w-0 items-center gap-2 rounded-md border border-accent/40 bg-accent-subtle p-3 font-medium text-accent-strong sm:w-2/5">
          <Network className="shrink-0" size={18} />
          <span className="break-all">{title}</span>
        </div>
        <ul className="min-w-0 flex-1 space-y-3 border-l border-accent/50 pl-5">
          {links.map((link) => (
            <li
              key={link.subjectSlug + ':' + link.slug}
              className="relative animate-fade-in before:absolute before:-left-5 before:top-1/2 before:w-5 before:border-t before:border-accent/50"
            >
              <Link
                prefetch={false}
                href={pageHref(link.slug, link.subjectSlug)}
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface p-3 text-sm hover:border-accent focus-ring"
              >
                <span className="break-all">
                  {link.title}
                  <small className="block text-foreground-tertiary">{link.subjectSlug}</small>
                </span>
                <ArrowUpRight className="shrink-0" size={14} />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

type Tab = 'paper' | 'outline' | 'compare' | 'network';
interface Props {
  preview: IngestPreview;
  page: IngestPreviewPage;
  subjectSlug: string;
  subjectId: string;
  jobId: string;
  pinned: boolean;
  pin: () => void;
  compare: (value: boolean) => void;
  verification?: string;
  running: boolean;
  loading?: boolean;
}
export function IngestPaper({
  preview,
  page,
  subjectId,
  subjectSlug,
  jobId,
  pinned,
  pin,
  compare,
  verification,
  running,
  loading = false,
}: Props) {
  const { t } = useI18n();
  const [tab, change] = useState<Tab>('paper');
  const article = useRef<HTMLDivElement>(null);
  const published = page.stage === 'published';
  const labels: Record<Tab, MessageKey> = {
    paper: published ? 'studio.published' : page.stage === 'planned' ? 'studio.plan' : 'studio.preview',
    outline: 'studio.outline',
    compare: 'studio.compare',
    network: 'studio.network',
  };
  function setTab(next: Tab) {
    change(next);
    compare(next === 'compare');
  }
  const content = useMemo(() => {
    if (!preview.body) return null;
    try {
      return renderMarkdown(preview.body, undefined, {
        math: true,
        previewImage: (src, alt) => {
          const prefix = '/api/assets/' + subjectSlug + '/';
          if (!src.startsWith(prefix) || !/^[-\w]+\.(webp|png|jpe?g|gif)$/i.test(src.slice(prefix.length)))
            return null;
          if (!published && !preview.images.includes(src)) return null;
          const params = new URLSearchParams({ subjectId, slug: page.slug, asset: src.slice(prefix.length) });
          const local = published ? src : '/api/jobs/' + encodeURIComponent(jobId) + '/preview?' + params;
          return process.env.NEXT_PUBLIC_WIKI_API_KEY ? (
            <AuthorizedImage key={local} src={local} alt={alt} />
          ) : (
            local
          );
        },
      });
    } catch {
      return <p className="whitespace-pre-wrap">{preview.body}</p>;
    }
  }, [preview.body, preview.images, subjectSlug, subjectId, page.slug, published, jobId]);
  // 已保存整页的临时大纲会被清掉，直接从实际渲染的小节建立导航。
  const [rendered, setRendered] = useState<string[]>([]);
  useEffect(() => {
    if (tab !== 'outline' || preview.headings.length) return;
    const nodes = article.current?.querySelectorAll('h2,h3');
    setRendered(Array.from(nodes ?? [], (h) => h.textContent ?? ''));
  }, [tab, content, preview.headings.length]);
  const headings = preview.headings.length ? preview.headings : rendered;
  const active = running && page.total > 0 && page.saved < page.total ? preview.headings[page.saved] : null;
  return (
    <article className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface shadow-xs [container-type:inline-size]">
      <div className="flex flex-wrap items-center justify-between gap-x-3 border-b border-border px-3 sm:px-5">
        <div className="flex min-w-0 gap-4 overflow-x-auto">
          {(Object.keys(labels) as Tab[])
            .filter((k) => published || k !== 'network')
            .map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={tab === k}
                className={cn(
                  'h-12 shrink-0 border-b-2 text-xs font-medium focus-ring sm:text-sm',
                  tab === k
                    ? 'border-accent text-accent-strong'
                    : 'border-transparent text-foreground-secondary hover:text-foreground',
                )}
                onClick={() => setTab(k)}
              >
                {t(labels[k])}
              </button>
            ))}
        </div>
        {!published && (
          <Button
            size="sm"
            className="my-1"
            intent={pinned ? 'secondary' : 'outline'}
            aria-pressed={pinned}
            onClick={pin}
          >
            <Bookmark size={14} className={pinned ? 'fill-current text-accent-strong' : ''} />
            {t(pinned ? 'studio.pinned' : 'studio.pin')}
          </Button>
        )}
      </div>
      <div className="ingest-content space-y-4 p-4 sm:p-6 xl:p-8">
        <div className="flex flex-wrap items-center gap-3 text-xs text-foreground-secondary">
          <span className="rounded-md bg-accent-subtle px-2 py-1 font-medium text-accent-strong">
            {t(
              published
                ? page.update
                  ? 'studio.updated'
                  : 'studio.created'
                : page.stage === 'planned'
                  ? page.update
                    ? 'studio.update'
                    : 'studio.new'
                  : 'studio.unpublished',
            )}
          </span>
          {!!page.total && t('studio.sections', { saved: page.saved, total: page.total })}
        </div>
        <h2 className="break-words text-xl font-semibold tracking-tight sm:text-2xl">{page.title}</h2>
        {verification && (
          <p className="rounded-lg bg-canvas px-3 py-2 text-xs leading-5 text-foreground-secondary">
            {verification}
          </p>
        )}
        {tab === 'compare' ? (
          <div data-ingest-compare className="ingest-compare">
            <section data-ingest-pane="body" className="min-w-0">
              <h3 className="mb-2 text-sm font-medium text-foreground-secondary">
                {t(published ? 'studio.comparePublished' : 'studio.compareDraft')}
              </h3>
              <div
                ref={article}
                className={cn(
                  proseClassName,
                  'ingest-compare-scroll overflow-x-auto [&_img]:max-w-full [&_img]:rounded-lg',
                )}
              >
                {loading ? <PaperSkeleton /> : content || <p>{page.summary || t('studio.waiting')}</p>}
              </div>
            </section>
            <section data-ingest-pane="sources" className="min-w-0">
              <h3 className="mb-2 text-sm font-medium text-foreground-secondary">{t('studio.compareSources')}</h3>
              <div className="ingest-compare-scroll">
                {loading ? <PaperSkeleton /> : <SourceExcerpts sources={preview.sources} />}
              </div>
            </section>
          </div>
        ) : null}
        {tab === 'network' && (loading ? <PaperSkeleton /> : <Connections links={preview.links} title={page.title} />)}
        {tab === 'outline' && (
          <div>
            {loading ? (
              <PaperSkeleton />
            ) : !headings.length ? (
              <p className="text-foreground-secondary">{t('studio.noOutline')}</p>
            ) : (
              headings.map((h, i) => {
                const ready = !page.total || i < page.saved;
                return (
                  <button
                    type="button"
                    key={i}
                    disabled={!ready}
                    className="flex w-full items-center gap-3 border-b border-border-subtle py-3 text-left text-sm hover:text-accent-strong disabled:text-foreground-tertiary"
                    onClick={() => {
                      setTab('paper');
                      requestAnimationFrame(() =>
                        article.current
                          ?.querySelectorAll(preview.headings.length ? 'h2' : 'h2,h3')
                          [i]?.scrollIntoView({ block: 'center' }),
                      );
                    }}
                  >
                    {ready ? (
                      <Check className="shrink-0 text-success" size={16} />
                    ) : active === h ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      <span>{i + 1}</span>
                    )}
                    <span className="min-w-0 break-words">{h}</span>
                  </button>
                );
              })
            )}
          </div>
        )}
        {tab !== 'compare' && (
          <div
            hidden={tab === 'outline' || tab === 'network'}
            ref={article}
            className={cn(proseClassName, 'overflow-x-auto [&_img]:max-w-full [&_img]:rounded-lg')}
          >
            {loading ? <PaperSkeleton /> : content || <p>{page.summary || t('studio.waiting')}</p>}
          </div>
        )}
        {active && tab === 'paper' && (
          <p className="flex items-center gap-3 rounded-md bg-canvas p-3 text-sm text-accent-strong">
            <span className="ig-blink h-2 w-2 shrink-0 rounded-full bg-accent" />
            {t('studio.writingSection', { title: active })}
          </p>
        )}
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-foreground-tertiary">
        {published ? (
          <Link
            prefetch={false}
            href={pageHref(page.slug, subjectSlug)}
            className={buttonVariants({ size: 'sm' })}
          >
            {t('studio.read')}
            <ArrowUpRight size={15} />
          </Link>
        ) : (
          <span className="flex items-center gap-1.5">
            <Info size={14} />
            {t('studio.provisional')}
          </span>
        )}
        <Button intent="ghost" size="sm" onClick={() => setTab(tab === 'paper' ? 'compare' : 'paper')}>
          {t(tab === 'paper' ? 'studio.compare' : labels.paper)}
          <ArrowUpRight size={14} />
        </Button>
      </footer>
    </article>
  );
}
