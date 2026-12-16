'use client';

import { useMotionPresence } from '@/hooks/use-motion-presence';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { ArrowLeft, ArrowUpRight, BookOpen, ChevronDown, ChevronRight, FileText, Focus, Maximize2 } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { IconButton } from '@/components/ui/icon-button';
import { Button, buttonVariants } from '@/components/ui/button';
import { TagLink } from '@/components/wiki/tag-link';
import { withSubjectParam } from '@/lib/subject-nav';
import { cn } from '@/lib/cn';
import { connections, type Direction } from '@/components/graph/graph-data';
import type { Exploration } from './exploration';

const FullMap = dynamic(() => import('./full-map').then((module) => module.FullMap), { ssr: false });
const directionKeys = { in: 'explore.in', out: 'explore.out', both: 'explore.both' } as const;
type Page = Exploration['pages'][number];
type Neighbor = { page: Page; direction: Direction };

export function Explorer({ data, subjectSlug }: { data: Exploration; subjectSlug: string }) {
  const { t } = useI18n();
  const [trail, setTrail] = useState<string[]>([]);
  const [expanded, setExpanded] = useState(false);
  const fullMap = useMotionPresence(expanded);
  const graph = useMemo(() => connections(data.edges), [data.edges]);
  const pages = useMemo(() => new Map(data.pages.map((p) => [p.slug, p])), [data.pages]);
  const current = pages.get(trail.at(-1) ?? '') ?? pages.get(data.initial ?? '');
  const center = useRef<HTMLAnchorElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pendingFocus = useRef<'center' | 'preview' | null>(null);
  useEffect(() => {
    if (pendingFocus.current === 'center') center.current?.focus({ preventScroll: true });
    if (pendingFocus.current === 'preview') heading.current?.focus();
    pendingFocus.current = null;
  }, [current?.slug]);
  const neighbors = useMemo(() => {
    const adjacent = current && graph.get(current.slug);
    const result: Neighbor[] = [];
    for (const page of data.pages) {
      const direction = adjacent?.get(page.slug);
      if (direction) result.push({ page, direction });
    }
    return result;
  }, [current, graph, data.pages]);
  if (!current) return null;

  const visit = (slug: string) => {
    if (pages.has(slug) && slug !== current.slug) setTrail((steps) => [...steps.slice(-49), slug]);
  };
  const href = withSubjectParam('/wiki/' + current.slug, subjectSlug);

  return (
    <div className="explorer">
      <div className="explorer-map min-w-0">
        <div className="flex items-center gap-2 px-3 pt-3 sm:px-5 sm:pt-5">
          <IconButton
            intent="outline"
            disabled={!trail.length}
            onClick={() => setTrail((steps) => steps.slice(0, -1))}
            aria-label={t('explore.back')}
            title={t('explore.back')}
          ><ArrowLeft /></IconButton>
          <label className="relative flex h-9 min-w-0 max-w-[55%] items-center rounded-md border border-border bg-surface text-sm font-medium shadow-xs">
            <Focus className="pointer-events-none absolute left-2.5 h-4 w-4 text-accent" aria-hidden />
            <select
              className="h-full w-full min-w-0 max-w-[230px] cursor-pointer appearance-none truncate rounded-md bg-transparent pl-8 pr-8 focus-ring"
              value={current.slug}
              aria-label={t('explore.choose')}
              onChange={(event) => visit(event.currentTarget.value)}
            >
              {data.pages.map((page) => <option key={page.slug} value={page.slug}>{page.title}</option>)}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 h-4 w-4 text-foreground-tertiary" aria-hidden />
          </label>
          <Button intent="outline" className="ml-auto shrink-0 shadow-xs" aria-label={t('explore.full')} onClick={() => setExpanded(true)}>
            <Maximize2 className="h-4 w-4" /><span className="hidden sm:inline">{t('explore.full')}</span>
          </Button>
        </div>
        <Neighborhood
          current={current}
          neighbors={neighbors}
          href={href}
          center={center}
          visit={(slug, keyboard) => {
            if (keyboard) pendingFocus.current = 'center';
            visit(slug);
          }}
          graph={graph}
        />
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-3 pb-4 text-xs text-foreground-secondary sm:justify-start sm:px-5">
          {(['out', 'in', 'both'] as const).map((dir) => (
            <span className="inline-flex items-center gap-1.5" key={dir}>
              <span className="map-dot" data-direction={dir} />{t(directionKeys[dir])}
            </span>
          ))}
          {neighbors.length > 8 && (
            <span className="text-foreground-tertiary sm:ml-auto">{t('explore.more', { shown: 8, total: neighbors.length })}</span>
          )}
        </div>
      </div>

      <section aria-label={t('explore.preview')} className="explorer-preview min-w-0 bg-surface">
        <div className="p-5 sm:p-6" aria-live="polite">
          <div className="motion-content" key={current.slug}>
            <div className="flex items-center gap-2 text-xs font-medium text-foreground-tertiary">
              <FileText className="h-4 w-4 text-accent" aria-hidden />{t('explore.preview')}
            </div>
            <h2 ref={heading} tabIndex={-1} className="mt-3 scroll-mt-12 outline-none line-clamp-2 break-words text-xl font-semibold leading-snug" title={current.title}>{current.title}</h2>
            {current.summary && <p className="mt-2 line-clamp-3 break-words text-sm leading-6 text-foreground-secondary">{current.summary}</p>}
            {!!current.tags.length && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {current.tags.slice(0, 3).map((tag) => <TagLink key={tag} tag={tag} subjectSlug={subjectSlug} />)}
              </div>
            )}
            <Link href={href} className={cn(buttonVariants(), 'mt-5 w-full')}>
              {t('explore.open')}<ArrowUpRight className="h-4 w-4" aria-hidden />
            </Link>
          </div>
        </div>
        <div key={'related:' + current.slug} className="motion-content flex min-h-0 flex-1 flex-col border-t border-border-subtle py-4">
          <h3 className="mb-2 flex items-center gap-2 px-5 text-sm font-semibold sm:px-6">
            {t('explore.connected')}<span className="text-xs tabular-nums text-foreground-tertiary">{neighbors.length}</span>
          </h3>
          {neighbors.length ? (
            <ul className="connected-pages max-h-60 overflow-y-auto px-3 sm:px-4">
              {neighbors.map(({ page, direction }) => (
                <li key={page.slug}>
                  <button
                    type="button"
                    onClick={() => {
                      pendingFocus.current = 'preview';
                      visit(page.slug);
                    }}
                    aria-label={t('explore.focus', { name: page.title })}
                    className="flex min-h-10 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm transition-colors hover:bg-subtle focus-ring"
                  >
                    <span className="map-dot" data-direction={direction} />
                    <span className="min-w-0 flex-1 truncate" title={page.title}>{page.title}</span>
                    <span className="text-xs text-foreground-tertiary">{t(directionKeys[direction])}</span>
                    <ChevronRight className="h-3.5 w-3.5 text-foreground-tertiary" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="px-5 text-sm leading-relaxed text-foreground-secondary sm:px-6">{t('explore.islandHint')}</p>}
        </div>
      </section>
      {fullMap.present && <FullMap onFocusPage={visit} motion={fullMap.props} currentSlug={current.slug} onClose={() => setExpanded(false)} />}
    </div>
  );
}

function Neighborhood({ current, neighbors, href, center, visit, graph }: {
  current: Page;
  neighbors: Neighbor[];
  href: string;
  center: React.RefObject<HTMLAnchorElement | null>;
  visit: (slug: string, keyboard: boolean) => void;
  graph: ReturnType<typeof connections>;
}) {
  const { t } = useI18n();
  // 一屏最多放八个可读标签。其余邻居从完整列表可达，图中只连真实存在的边。
  const points = useMemo(() => {
    const visible = neighbors.slice(0, 8);
    return visible.map(({ page, direction }, i) => {
      const angle = (2 * Math.PI * i) / visible.length - (visible.length === 2 ? 0 : Math.PI / 2);
      return { page, direction, x: 50 + 35 * Math.cos(angle), y: 47 + 36 * Math.sin(angle) };
    });
  }, [neighbors]);
  const field = useMapMotion(current.slug, points);

  return (
    <div ref={field} role="group" aria-label={t('explore.connected')} className="map-field relative isolate flex-1">
      <svg key={current.slug} className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {points.map(({ page, direction, x, y }, index) => (
          <g key={page.slug} data-direction={direction}>
            {points.slice(index + 1).map((other) => graph.get(page.slug)?.has(other.page.slug) && (
              <path key={other.page.slug}
                d={`M${x} ${y} Q ${50 + .72 * (x + other.x - 100)} ${47 + .72 * (y + other.y - 94)} ${other.x} ${other.y}`}
                className="map-arc" vectorEffect="non-scaling-stroke" />
            ))}
            <path d={`M50 47 Q ${(x+50)/2 - (y-47)/8} ${(y+47)/2 + (x-50)/8} ${x} ${y}`}
              className="map-spoke" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
      <Link ref={center} data-node={current.slug} href={href} aria-label={t('explore.read', { name: current.title })}
        className="map-node map-center focus-ring" title={current.title}>
        <span className="map-core"><BookOpen className="h-6 w-6" aria-hidden /></span>
        <span key={current.slug} className="map-label">{current.title}</span>
      </Link>
      {points.map(({ page, direction, x, y }) => (
        <button key={page.slug} type="button" data-node={page.slug} className="map-node focus-ring" data-direction={direction}
          style={{ left: x + '%', top: y + '%' }} title={page.title} onClick={(event) => visit(page.slug, event.detail === 0)}
          aria-label={t('explore.focus', { name: page.title })}>
          <span className="map-core" />
          <span className="map-label">{page.title}</span>
        </button>
      ))}
      {!points.length && <p className="absolute inset-x-3 top-[73%] text-center text-sm text-foreground-secondary">{t('explore.island')}</p>}
    </div>
  );
}

type Position = { x: number; y: number };

/** 同一页面的圆点从旧位置过渡到新位置。文字和点击区域始终在目标位置。 */
function useMapMotion(slug: string, points: Array<Position & { page: Page }>) {
  const field = useRef<HTMLDivElement>(null);
  const previous = useRef<{ center: string; positions: Map<string, Position> } | null>(null);
  useLayoutEffect(() => {
    const last = previous.current;
    const positions = new Map<string, Position>(points.map(({ page, x, y }) => [page.slug, { x, y }]));
    positions.set(slug, { x: 50, y: 47 });
    previous.current = { center: slug, positions };
    const root = field.current;
    if (!root || !last || last.center === slug || !root.animate) return;
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (media?.matches) return;

    const width = root.clientWidth;
    const height = root.clientHeight;
    const animations: Animation[] = [];
    for (const dot of root.querySelectorAll<HTMLElement>('[data-node] > .map-core')) {
      const id = dot.parentElement!.dataset.node!;
      const from = last.positions.get(id);
      const to = positions.get(id)!;
      const dx = from ? Math.round((from.x - to.x) * width / 100) : 0;
      const dy = from ? Math.round((from.y - to.y) * height / 100) : 0;
      const scale = id === slug ? .5 : id === last.center ? 1.9 : from ? 1 : .72;
      animations.push(dot.animate([
        { translate: dx + 'px ' + dy + 'px', scale, opacity: from ? 1 : 0 },
        { translate: '0px 0px', scale: 1, opacity: 1 },
      ], { duration: 240, easing: 'cubic-bezier(.2, .8, .2, 1)' }));
    }
    const cancel = () => animations.forEach((animation) => animation.cancel());
    media?.addEventListener?.('change', cancel);
    return () => {
      media?.removeEventListener?.('change', cancel);
      cancel();
    };
  }, [slug, points]);

  return field;
}
