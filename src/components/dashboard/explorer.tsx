'use client';

import { prefersReducedMotion, watchMotionChange } from '@/lib/device-appearance';
import { useDialogSession, useMotionPresence } from '@/hooks/use-motion-presence';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Plus,
  Minus,
  LocateFixed,
  Waypoints,
  Maximize2,
} from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { IconButton } from '@/components/ui/icon-button';
import { usePointerDrag } from '@/hooks/use-pointer-drag';
import { placeLabels } from '@/components/graph/label-placement';
import type { LayoutSnapshot } from '@/components/graph/graph-layout';
import { withSubjectParam } from '@/lib/subject-nav';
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
  const session = useDialogSession(expanded);
  const initialLayout = useRef<LayoutSnapshot | null>(null);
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
    <section aria-labelledby="explore-heading">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <h2 id="explore-heading" className="mr-auto text-base font-semibold">
          {t('explore.network')}
        </h2>
        <div className="explorer-controls flex min-w-0 max-w-full items-center gap-1">
          <IconButton
            size="sm"
            disabled={!trail.length}
            onClick={() => setTrail((steps) => steps.slice(0, -1))}
            aria-label={t('explore.back')}
            title={t('explore.back')}
          >
            <ArrowLeft />
          </IconButton>
          <label className="relative flex h-8 min-w-0 items-center rounded-md text-[13px] text-foreground-secondary hover:bg-subtle">
            <select
              className="h-full w-full min-w-0 max-w-[148px] cursor-pointer appearance-none truncate rounded-md bg-transparent pl-1 pr-6 focus-ring"
              value={current.slug}
              aria-label={t('explore.choose')}
              onChange={(e) => visit(e.currentTarget.value)}
            >
              {data.pages.map((page) => (
                <option key={page.slug} value={page.slug}>
                  {page.title}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-1 h-3.5 w-3.5" aria-hidden />
          </label>
          <span className="mx-1.5 h-3.5 w-px shrink-0 bg-border" />
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1.5 rounded py-1 text-[13px] text-foreground-tertiary hover:text-link focus-ring"
            aria-label={t('explore.full')}
            onClick={() => setExpanded(true)}
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden />
            <span>{t('explore.full')}</span>
          </button>
        </div>
      </div>
      <div className="explorer">
        <div className="explorer-map min-w-0">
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
        </div>
        <section aria-label={t('explore.preview')} className="explorer-preview min-w-0">
          <div className="px-5 pt-4 sm:px-6" aria-live="polite">
            <div className="motion-content" key={current.slug}>
              <div className="flex items-center justify-between gap-2 text-xs text-accent-strong">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                  {current.tags[0] ? (
                    <Link
                      prefetch={false}
                      href={withSubjectParam('/tags/' + encodeURIComponent(current.tags[0]), subjectSlug)}
                      className="truncate rounded hover:underline focus-ring"
                    >
                      {current.tags[0]}
                    </Link>
                  ) : (
                    t('explore.preview')
                  )}
                </span>
                <Link
                  href={href}
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-foreground-secondary hover:bg-subtle focus-ring lg:h-8 lg:w-8"
                  title={t('explore.open')}
                  aria-label={t('explore.open')}
                >
                  <ArrowUpRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
              <h3
                ref={heading}
                aria-label={current.title}
                tabIndex={-1}
                title={current.title}
                className="mt-2 line-clamp-2 scroll-mt-12 text-xl font-semibold leading-snug outline-none [overflow-wrap:anywhere]"
              >
                <Link
                  href={href}
                  aria-label={t('explore.read', { name: current.title })}
                  className="rounded hover:text-link focus-ring"
                >
                  {current.title}
                </Link>
              </h3>
              {current.summary && (
                <p className="mt-2 line-clamp-3 text-[13px] leading-6 text-foreground-secondary [overflow-wrap:anywhere]">
                  {current.summary}
                </p>
              )}
            </div>
          </div>
          <div
            key={'related:' + current.slug}
            className="motion-content mt-4 flex min-h-0 flex-1 flex-col pb-3"
          >
            <h4 className="mx-5 mb-1.5 flex items-center gap-2 border-t border-border-subtle pt-3 text-xs font-medium text-foreground-secondary sm:mx-6">
              {t('explore.connected')}
              <span className="tabular-nums text-foreground-tertiary">{neighbors.length}</span>
              {neighbors.length > 8 && (
                <span className="ml-auto text-xs text-foreground-tertiary">
                  {t('explore.more', { shown: 8, total: neighbors.length })}
                </span>
              )}
            </h4>
            {neighbors.length ? (
              <ul className="connected-pages max-h-60 overflow-y-auto overscroll-contain px-3 sm:px-4">
                {neighbors.map(({ page, direction }) => (
                  <li key={page.slug}>
                    <div className="explore-neighbor flex min-h-9 items-center rounded-md hover:bg-subtle focus-within:bg-subtle">
                      <button
                        type="button"
                        title={page.title}
                        aria-label={t('explore.focus', { name: page.title })}
                        className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-left text-[13px] focus-ring lg:min-h-9"
                        onClick={(e) => {
                          if (!e.detail) pendingFocus.current = 'preview';
                          visit(page.slug);
                        }}
                      >
                        <Waypoints
                          aria-hidden
                          className="h-3.5 w-3.5 shrink-0 stroke-[rgb(var(--node-color))]"
                          data-direction={direction}
                        />
                        <span className="min-w-0 flex-1 truncate">{page.title}</span>
                        <span className="text-xs text-foreground-tertiary">{t(directionKeys[direction])}</span>
                        <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-foreground-tertiary" />
                      </button>
                      <Link
                        href={withSubjectParam('/wiki/' + page.slug, subjectSlug)}
                        aria-label={t('explore.read', { name: page.title })}
                        title={t('explore.read', { name: page.title })}
                        className="explore-direct grid h-11 w-11 shrink-0 place-items-center rounded-md text-foreground-tertiary transition-colors hover:bg-subtle hover:text-accent-strong focus-ring lg:h-8 lg:w-8"
                      >
                        <ArrowUpRight aria-hidden className="h-3.5 w-3.5" />
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-2 text-sm text-foreground-tertiary sm:px-6">{t('explore.islandHint')}</p>
            )}
          </div>
        </section>
      </div>
      {fullMap.present && (
        <FullMap
          key={session}
          initialLayout={initialLayout}
          onFocusPage={visit}
          motion={fullMap.props}
          currentSlug={current.slug}
          onClose={() => setExpanded(false)}
        />
      )}
    </section>
  );
}

function Neighborhood({
  current,
  neighbors,
  href,
  center,
  visit,
  graph,
}: {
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
  const [size, setSize] = useState({ width: 680, height: 308, diameter: 32 });
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = el;
      const diameter = center.current?.offsetWidth || 32;
      if (!width || !height) return;
      setSize((old) => old.width === width && old.height === height && old.diameter === diameter
        ? old
        : { width, height, diameter });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (center.current) observer.observe(center.current);
    return () => observer.disconnect();
  }, [field, center]);
  const initial = { slug: current.slug, zoom: 1, x: 0, y: 0, offsets: new Map<string, Position>() };
  const [moved, setMoved] = useState(initial);
  const view = moved.slug === current.slug ? moved : initial;
  const pressed = useRef(false);
  const dragging = useRef(false);
  const startDrag = usePointerDrag(true);
  const offsets = view.offsets.size
    ? fitMapOffsets([{ page: current, x: 50, y: 47 }, ...points], view, size)
    : view.offsets;
  const position = (page: Page, base: Position) => {
    const shift = offsets.get(page.slug);
    return {
      page,
      x: 50 + (base.x - 50) * view.zoom + view.x + (shift?.x ?? 0),
      y: 47 + (base.y - 47) * view.zoom + view.y + (shift?.y ?? 0),
    };
  };
  const root = position(current, { x: 50, y: 47 });
  const plotted = points.map((p) => ({ ...position(p.page, p), direction: p.direction }));
  const all = [root, ...plotted];
  const { width, height } = size;
  const labels = placeLabels(
    all.map(({ page, x, y }, i) => ({
      id: page.slug,
      x: (x * width) / 100,
      y: (y * height) / 100,
      radius: i === 0 ? Math.max(23, size.diameter / 2) : size.diameter / 2,
      width: Math.min(
        i === 0 ? 200 : 152,
        18 + Array.from(page.title).reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 8 : 15), 0),
      ),
    })),
    width,
    height,
    [],
  );
  const label = ({ page, x, y }: typeof root) => {
    const rect = labels.find((r) => r.id === page.slug);
    return (
      rect && (
        <span
          className="map-label"
          style={{ left: rect.x - (x * width) / 100, top: rect.y - (y * height) / 100, width: rect.width }}
        >
          {page.title}
        </span>
      )
    );
  };
  const pointStyle = (p: Position) => ({ left: p.x + '%', top: p.y + '%' });
  const clamp = (n: number, limit: number) => Math.min(limit, Math.max(-limit, n));
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    // 触屏、鼠标和笔各自都可以有主指针，同一次拖动只允许一个起点。
    if (pressed.current || e.isPrimary === false || e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const touch = e.pointerType === 'touch';
    // 浏览器可能把标签旁的触点派给标签。只在拖动起点核对画布内的实际落点，轻触仍走原生点击。
    const hit = touch && document.elementFromPoint?.(e.clientX, e.clientY);
    const origin = hit && e.currentTarget.contains(hit) ? hit : e.target as Element;
    const handle = origin.closest<HTMLElement>('[data-node]');
    const node = handle?.dataset.node;
    // 只在按下时读取一次热区，移动时用画布坐标。保留桌面原有的边距与间隔。
    const diameter = handle?.offsetWidth || size.diameter;
    const { edge, clearance } = mapSpacing(diameter);
    if (diameter !== size.diameter) setSize({ width, height, diameter });
    const x = e.clientX,
      y = e.clientY;
    pressed.current = true;
    dragging.current = false;
    startDrag(e.pointerId, 'grabbing', (event) => {
      const dx = event.clientX - x,
        dy = event.clientY - y;
      if (!dragging.current) {
        if (Math.hypot(dx, dy) < (touch ? 8 : 4)) return;
        // 空白处纵滑交给浏览器，避免收到 pointercancel 前先带偏图谱。
        if (touch && !node && Math.abs(dy) > Math.abs(dx)) return;
      }
      dragging.current = true;
      if (node) {
        const point = all.find((p) => p.page.slug === node);
        if (!point) return;
        const px = (point.x * width) / 100 + dx,
          py = (point.y * height) / 100 + dy;
        if (px < edge || px > width - edge || py < edge || py > height - edge) return;
        if (
          all.some((p) => p !== point && Math.hypot((p.x * width) / 100 - px, (p.y * height) / 100 - py) < clearance)
        )
          return;
        const next = new Map(offsets);
        const old = offsets.get(node);
        next.set(node, { x: (old?.x ?? 0) + (dx / width) * 100, y: (old?.y ?? 0) + (dy / height) * 100 });
        setMoved({ ...view, offsets: next });
      } else
        setMoved({
          ...view,
          x: clamp(view.x + (dx / width) * 100, 40),
          y: clamp(view.y + (dy / height) * 100, 38),
        });
    }, {
      styleTarget: touch ? e.currentTarget : undefined,
      cancelOnResize: true,
      finish: (event) => {
        pressed.current = false;
        if (event?.type !== 'pointerup' && dragging.current) setMoved(view);
      },
    });
  };
  const zoom = (factor: number) => setMoved({ ...view, zoom: Math.max(0.78, Math.min(2, view.zoom * factor)) });
  return (
    <>
      <div
        ref={field}
        role="group"
        aria-label={t('explore.connected')}
        className="map-field relative isolate min-h-0 flex-1 overflow-hidden"
        onPointerDown={drag}
        onClickCapture={(e) => {
          if (e.detail && (pressed.current || dragging.current)) {
            e.preventDefault();
            e.stopPropagation();
            if (!pressed.current) dragging.current = false;
          }
        }}
      >
        <svg
          key={current.slug}
          className="pointer-events-none absolute inset-0 h-full w-full"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden
        >
          {plotted.map(({ page, direction, x, y }, index) => (
            <g key={page.slug} data-direction={direction}>
              {plotted
                .slice(index + 1)
                .map(
                  (other) =>
                    graph.get(page.slug)?.has(other.page.slug) && (
                      <path
                        key={other.page.slug}
                        d={curve({ x, y }, other, 0.08)}
                        className="map-arc"
                        vectorEffect="non-scaling-stroke"
                      />
                    ),
                )}
              <path d={curve(root, { x, y }, 0.065)} className="map-spoke" vectorEffect="non-scaling-stroke" />
            </g>
          ))}
        </svg>
        <Link
          ref={center}
          data-node={current.slug}
          href={href}
          draggable={false}
          aria-label={t('explore.read', { name: current.title })}
          className="map-node map-center focus-ring"
          style={pointStyle(root)}
          title={current.title}
        >
          <span className="map-core">
            <Waypoints className="h-5 w-5" aria-hidden />
          </span>
          {label(root)}
        </Link>
        {plotted.map((p) => (
          <button
            key={p.page.slug}
            data-node={p.page.slug}
            type="button"
            className="map-node focus-ring"
            data-direction={p.direction}
            style={pointStyle(p)}
            title={p.page.title}
            onClick={(e) => visit(p.page.slug, e.detail === 0)}
            aria-label={t('explore.focus', { name: p.page.title })}
          >
            <span className="map-core" />
            {label(p)}
          </button>
        ))}
        {!points.length && (
          <p className="pointer-events-none absolute inset-x-3 top-[73%] text-center text-sm text-foreground-secondary">
            {t('explore.island')}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 pb-3">
        <div className="inline-flex items-center rounded-lg border border-border bg-surface shadow-xs">
          <IconButton
            size="sm"
            aria-label={t('wiki.diagram.zoomOut')}
            onClick={() => zoom(1 / 1.18)}
            disabled={view.zoom <= 0.78}
          >
            <Minus />
          </IconButton>
          <IconButton
            size="sm"
            aria-label={t('wiki.diagram.zoomIn')}
            onClick={() => zoom(1.18)}
            disabled={view.zoom >= 2}
          >
            <Plus />
          </IconButton>
          <span className="mx-0.5 h-4 w-px bg-border" />
          <IconButton
            size="sm"
            aria-label={t('explore.reset')}
            title={t('explore.reset')}
            onClick={() => setMoved(initial)}
          >
            <LocateFixed />
          </IconButton>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-foreground-tertiary">
          {(['out', 'in', 'both'] as const).map((dir) => (
            <span className="inline-flex items-center gap-1.5" key={dir}>
              <span className="map-dot" data-direction={dir} />
              {t(directionKeys[dir])}
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

function curve(a: Position, b: Position, bend: number) {
  return (
    'M' +
    a.x +
    ' ' +
    a.y +
    ' Q ' +
    ((a.x + b.x) / 2 - (b.y - a.y) * bend) +
    ' ' +
    ((a.y + b.y) / 2 + (b.x - a.x) * bend) +
    ' ' +
    b.x +
    ' ' +
    b.y
  );
}

type Position = { x: number; y: number };

function mapSpacing(diameter: number) {
  return { edge: Math.max(18, diameter / 2), clearance: Math.max(40, diameter) };
}

// 缩放或旋转使拖动后的热区相交或越界时，按比例收回偏移。空间恢复后仍能回到原位置。
function fitMapOffsets(
  points: Array<Position & { page: Page }>,
  view: Position & { offsets: Map<string, Position>; zoom: number },
  { width, height, diameter }: { width: number; height: number; diameter: number },
) {
  const { offsets, zoom } = view;
  const { edge, clearance } = mapSpacing(diameter);
  const base = points.map(({ page, x, y }) => ({
    x: (50 + (x - 50) * zoom + view.x) * width / 100,
    y: (47 + (y - 47) * zoom + view.y) * height / 100,
    offset: offsets.get(page.slug),
  }));
  // 画布本身允许平移、放大到视口外，仅约束手动偏移额外产生的越界。
  const blockedAt = (scale: number) => {
    const centers = base.map(({ x, y, offset }) => ({
      x: x + (offset?.x ?? 0) * scale * width / 100,
      y: y + (offset?.y ?? 0) * scale * height / 100,
    }));
    if (centers.some(({ x, y }, i) =>
      x < Math.min(edge, base[i].x) || x > Math.max(width - edge, base[i].x) ||
      y < Math.min(edge, base[i].y) || y > Math.max(height - edge, base[i].y),
    )) return true;
    return centers.some((a, i) =>
      centers.some((b, j) => i < j && Math.hypot(a.x - b.x, a.y - b.y) < clearance),
    );
  };
  if (!blockedAt(1)) return offsets;
  let safe = 0, blocked = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (safe + blocked) / 2;
    if (blockedAt(mid)) blocked = mid;
    else safe = mid;
  }
  return new Map(Array.from(offsets, ([slug, p]) => [slug, { x: p.x * safe, y: p.y * safe }]));
}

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
    if (prefersReducedMotion()) return;

    const width = root.clientWidth;
    const height = root.clientHeight;
    const animations: Animation[] = [];
    for (const dot of root.querySelectorAll<HTMLElement>('[data-node] > .map-core')) {
      const id = dot.parentElement!.dataset.node!;
      const from = last.positions.get(id);
      const to = positions.get(id)!;
      const dx = from ? Math.round(((from.x - to.x) * width) / 100) : 0;
      const dy = from ? Math.round(((from.y - to.y) * height) / 100) : 0;
      const scale = id === slug ? 0.5 : id === last.center ? 1.9 : from ? 1 : 0.72;
      animations.push(
        dot.animate(
          [
            { translate: dx + 'px ' + dy + 'px', scale, opacity: from ? 1 : 0 },
            { translate: '0px 0px', scale: 1, opacity: 1 },
          ],
          { duration: 240, easing: 'cubic-bezier(.2, .8, .2, 1)' },
        ),
      );
    }
    const cancel = () => animations.forEach((animation) => animation.cancel());
    const unsubscribe = watchMotionChange(cancel);
    return () => {
      unsubscribe();
      cancel();
    };
  }, [slug, points]);

  return field;
}
