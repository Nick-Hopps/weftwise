'use client';

import type { MotionProps } from '@/hooks/use-motion-presence';
import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { fitFullscreen } from '@/components/graph/label-placement';
import { FullscreenGraph } from '@/components/graph/fullscreen-graph';
import { useWikiGraph } from '@/components/graph/use-wiki-graph';
import type { LayoutSnapshot } from '@/components/graph/graph-layout';
import { GraphErrorState } from '@/components/graph/empty-graph-state';
import { useI18n } from '@/components/i18n-provider';

/** 首页局部关系图无需加载 Cytoscape。用户展开全图后才创建完整图实例。 */
export function FullMap({ currentSlug, onClose, motion, onFocusPage, initialLayout }: {
  initialLayout?: React.RefObject<LayoutSnapshot | null>;
  onFocusPage?: (slug: string) => void;
  currentSlug: string;
  onClose: () => void;
  motion?: MotionProps;
}) {
  const { t } = useI18n();
  const canvas = useRef<HTMLDivElement>(null);
  const graph = useWikiGraph(canvas, currentSlug, 'overview', { initialLayout, closing: !!motion?.inert });
  return createPortal(
    <FullscreenGraph
      motion={motion}
      fullscreenRef={canvas}
      graphRef={graph.cyRef}
      cy={graph.readyGraph}
      currentSlug={currentSlug}
      onFocusPage={onFocusPage}
      stats={graph.stats}
      hasCurrent={false}
      onRecenter={() => graph.cyRef.current && fitFullscreen(graph.cyRef.current)}
      onClose={onClose}
      mode={graph.mode}
      onModeChange={(mode) => void graph.setMode(mode)}
      masteryDist={graph.masteryDist}
      masteryError={graph.masteryError}
      selectedSlug={graph.selectedSlug}
      onCloseInspector={() => graph.setSelectedSlug(null)}
    >
      {graph.loadFailed && <GraphErrorState onRetry={graph.retry} />}
      {(graph.isLoading || graph.isEmpty) && (
        <p role="status" className="pointer-events-none absolute inset-0 grid place-content-center text-sm text-foreground-secondary">
          {t(graph.isLoading ? 'graph.drawing' : 'graph.empty.title')}
        </p>
      )}
    </FullscreenGraph>,
    document.body,
  );
}
