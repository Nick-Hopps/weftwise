'use client';

/**
 * 全屏图浮层外壳 —— 顶栏、画布宿主、图例与操作提示。
 * 首页在打开时首次创建图，阅读页复用上下文中的图。两种入口共用缩放与退出逻辑。
 */

import { GRAPH_GROUP_COLORS } from '@/lib/theme/graph-groups';
import type { GraphStats } from './use-wiki-graph';
import { fitFullscreen } from './label-placement';
import { GraphLabels } from './graph-labels';
import { GraphNavigator } from './graph-navigator';
import { useEffect } from 'react';
import type cytoscape from 'cytoscape';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { Compass, Minus, Minimize2, Plus, Target } from 'lucide-react';
import type { MotionProps } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { IconButton } from '@/components/ui/icon-button';
import { Kbd } from '@/components/ui/kbd';
import { Segmented } from '@/components/ui/segmented';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';
import { MasteryInspector } from './mastery-inspector';
import type { GraphMode } from './graph-stylesheet';
import type { MasteryDistribution } from './mastery-layer';

interface FullscreenGraphProps {
  cy?: cytoscape.Core | null;
  currentSlug?: string;
  onNavigate?: () => void;
  onFocusPage?: (slug: string) => void;
  motion?: MotionProps;
  fullscreenRef: React.RefObject<HTMLDivElement | null>;
  graphRef: React.RefObject<cytoscape.Core | null>;
  children?: React.ReactNode;
  stats: GraphStats;
  hasCurrent: boolean;
  onRecenter: () => void;
  onClose: () => void;
  mode: GraphMode;
  onModeChange: (next: GraphMode) => void;
  masteryDist: MasteryDistribution | null;
  masteryError: string | null;
  selectedSlug: string | null;
  onCloseInspector: () => void;
}

export function FullscreenGraph({
  cy,
  currentSlug,
  onFocusPage,
  onNavigate,
  motion,
  fullscreenRef,
  graphRef,
  children,
  stats,
  hasCurrent,
  onRecenter,
  onClose,
  mode,
  onModeChange,
  masteryDist,
  masteryError,
  selectedSlug,
  onCloseInspector,
}: FullscreenGraphProps) {
  const { t } = useI18n();
  const openPage = () => {
    onClose();
    onNavigate?.();
  };
  const mastery = mode === 'mastery';
  const inspected = mastery && selectedSlug ? cy?.getElementById(selectedSlug) : undefined;
  const active = !motion?.inert;
  const dialog = useDialogFocus(active);
  const { slug: subjectSlug } = useCurrentSubject();
  useEffect(() => {
    if (!active) return;
    const fit = () => {
      const cy = graphRef.current;
      if (!cy) return;
      cy.resize();
      fitFullscreen(cy);
    };
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [graphRef, active]);

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const focusedDialog = document.activeElement?.closest('[role="dialog"]');
      if (focusedDialog && focusedDialog !== dialog.current) return;
      if (selectedSlug) onCloseInspector();
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, dialog, selectedSlug, onCloseInspector, onClose]);

  useEffect(() => {
    if (active && selectedSlug && !mastery && selectedSlug !== currentSlug) onFocusPage?.(selectedSlug);
  }, [active, currentSlug, mastery, onFocusPage, selectedSlug]);

  const zoomBy = (factor: number) => {
    const cy = graphRef.current;
    if (!cy) return;
    cy.zoom({
      level: Math.min(cy.maxZoom(), Math.max(cy.minZoom(), cy.zoom() * factor)),
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    });
  };
  return (
    <div
      {...motion}
      data-motion="fullscreen"
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={t('graph.fullscreen')}
      className="theme-graph fixed inset-0 z-sheet flex flex-col bg-canvas"
      style={{
        backgroundImage:
          'radial-gradient(1100px 560px at 50% -10%, rgb(var(--color-accent-subtle) / 0.55) 0%, transparent 55%)',
      }}
    >
      {/* Top bar */}
      <header className="relative z-10 flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border bg-surface/90 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-base font-semibold tracking-tight text-foreground">{t('graph.title')}</h2>
          <span className="text-xs tabular-nums leading-5 text-foreground-secondary">
            {mastery && masteryDist ? (
              // 数字不印在节点上（label 已是标题，再叠数字会挤爆；且四态本就不是标量分数，
              // 印一个「72」是假精度）。分布放这里，明细放证据面板。
              <>
                {t('graph.mastery.mastered')} {masteryDist.mastered}
                <span className="mx-1.5 text-foreground-disabled">·</span>
                {t('graph.mastery.exposed')} {masteryDist.exposed}
                <span className="mx-1.5 text-foreground-disabled">·</span>
                {t('graph.mastery.struggling')} {masteryDist.struggling}
                <span className="mx-1.5 text-foreground-disabled">·</span>
                {t('graph.mastery.unknown')} {masteryDist.unknown}
              </>
            ) : (
              <>
                {t('graph.nodes', { count: stats.nodes })}
                <span className="mx-1.5 text-foreground-disabled">·</span>
                {t('graph.links', { count: stats.edges })}
                {stats.orphans > 0 && (
                  <>
                    <span className="mx-1.5 text-foreground-disabled">·</span>
                    <span className="text-foreground-tertiary">
                      {t('graph.orphans', { count: stats.orphans })}
                    </span>
                  </>
                )}
              </>
            )}
          </span>
          {masteryError && <span className="text-xs text-danger">{t('graph.mastery.loadFailed')}</span>}
        </div>
        <div className="ml-auto flex max-w-full items-center gap-1.5 max-sm:w-full max-sm:[&>div]:mr-auto [&>button]:shrink-0">
          {/* 切换入口**只在这里**——掌握度是一次主动的审计动作，不是常驻视图状态，
              退出全屏即重置（F1b）。 */}
          <Segmented<GraphMode>
            value={mode}
            onChange={onModeChange}
            aria-label={t('graph.mode.label')}
            options={[
              { value: 'structure', label: t('graph.mode.structure') },
              { value: 'mastery', label: t('graph.mode.mastery') },
            ]}
          />
          <IconButton
            size="base"
            onClick={onRecenter}
            aria-label={hasCurrent ? t('graph.centerCurrent') : t('graph.fit')}
            data-tip={hasCurrent ? t('graph.centerCurrent') : t('graph.fitTip')}
            className="tip tip-l"
          >
            {hasCurrent ? <Target /> : <Compass />}
          </IconButton>
          <IconButton
            size="base"
            data-initial-focus
            onClick={onClose}
            aria-label={t('graph.closeFullscreen')}
            data-tip={t('graph.exitFullscreen')}
            className="tip tip-l"
          >
            <Minimize2 />
          </IconButton>
        </div>
      </header>

      {/* Canvas */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="graph-board relative min-h-0 min-w-0 flex-1">
            <div ref={fullscreenRef} className={cn('absolute inset-0', !cy && 'invisible')} />
            {cy && <GraphLabels cy={cy} selected={selectedSlug ?? currentSlug} />}
            {children}
          </div>
          <div
            data-graph-legend=""
            className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-surface px-4 py-2.5 text-xs"
          >
            {stats.nodes > 0 && (
              <div className="inline-flex items-center rounded-lg border border-border">
                <IconButton
                  size="sm"
                  onClick={() => zoomBy(1 / 1.4)}
                  aria-label={t('wiki.diagram.zoomOut')}
                  title={t('wiki.diagram.zoomOut')}
                >
                  <Minus />
                </IconButton>
                <IconButton
                  size="sm"
                  onClick={() => zoomBy(1.4)}
                  aria-label={t('wiki.diagram.zoomIn')}
                  title={t('wiki.diagram.zoomIn')}
                >
                  <Plus />
                </IconButton>
              </div>
            )}
            <span className="hidden text-[11px] font-medium text-foreground-tertiary lg:block">
              {t('graph.legend')}
            </span>
            {mastery ? (
              <>
                <LegendRow color="var(--color-graph-mastery-mastered)" label={t('graph.mastery.mastered')} />
                <LegendRow color="var(--color-graph-mastery-exposed)" label={t('graph.mastery.exposed')} />
                <LegendRow
                  color="var(--color-graph-mastery-struggling)"
                  label={t('graph.mastery.struggling')}
                  ring
                />
                <LegendRow color="var(--color-graph-orphan)" label={t('graph.mastery.unknown')} />
              </>
            ) : (
              <>
                <LegendRow
                  color="var(--color-graph-active)"
                  label={hasCurrent && !selectedSlug ? t('graph.currentPage') : t('graph.active')}
                  ring
                />
                {stats.groups?.map((tag, index) => (
                  <LegendRow key={tag} color={'var(' + GRAPH_GROUP_COLORS[index] + ')'} label={tag} />
                ))}
                <LegendRow
                  color="var(--color-graph-node)"
                  label={t(stats.groups?.length ? 'graph.other' : 'graph.linkedPage')}
                />
                <LegendRow color="var(--color-graph-orphan)" label={t('graph.orphan')} />
              </>
            )}
            <span
              data-graph-control
              className="ml-auto hidden items-center gap-2 text-xs text-foreground-tertiary xl:inline-flex"
            >
              <Kbd>{t('graph.input.drag')}</Kbd>
              {t('graph.drag')}
              <Kbd>{t('graph.input.click')}</Kbd>
              {t(mastery ? 'graph.clickInspect' : 'graph.click')}
              <Kbd>Esc</Kbd>
              {t('graph.close')}
            </span>
          </div>
        </div>
        {(cy || (mastery && selectedSlug)) && (
          <aside className="graph-navigator relative z-10 flex min-h-0 min-w-0 shrink-0 flex-col border-border bg-surface">
            {cy && (
              <GraphNavigator
                cy={cy}
                selected={selectedSlug ?? currentSlug ?? null}
                subjectSlug={subjectSlug}
                mastery={mastery}
                onClose={openPage}
              />
            )}
            {mastery &&
              (selectedSlug ? (
                <MasteryInspector
                  key={selectedSlug}
                  active={active}
                  slug={selectedSlug}
                  title={inspected?.data('label')}
                  showSlug={inspected?.data('duplicateLabel')}
                  subjectSlug={subjectSlug}
                  onNavigate={openPage}
                  onClose={onCloseInspector}
                />
              ) : (
                <p className="px-5 pb-4 text-sm leading-6 text-foreground-secondary">
                  {t('graph.evidenceHelp')}
                </p>
              ))}
          </aside>
        )}
      </div>
    </div>
  );
}

function LegendRow({ color, label, ring }: { color: string; label: string; ring?: boolean }) {
  return (
    <div title={label} className="flex min-w-0 max-w-[140px] items-center gap-2 text-foreground-secondary">
      <span
        aria-hidden
        className={cn('h-2.5 w-2.5 shrink-0 rounded-full', ring && 'ring-2 ring-offset-1 ring-offset-surface')}
        style={{ backgroundColor: `rgb(${color})`, boxShadow: ring ? `0 0 0 1.5px rgb(${color})` : undefined }}
      />
      <span className="truncate">{label}</span>
    </div>
  );
}
