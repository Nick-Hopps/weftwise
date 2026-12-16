'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef } from 'react';
import type { Core } from 'cytoscape';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { withSubjectParam } from '@/lib/subject-nav';
import { useI18n } from '@/components/i18n-provider';
import { fitFullscreen, placeLabels } from './label-placement';

function pages(cy: Core) {
  return cy.nodes().map(node => ({
    id: node.id(), title: String(node.data('label')), node,
  }));
}

export function GraphLabels({ cy, selected }: { cy: Core; selected?: string }) {
  const layer = useRef<HTMLDivElement>(null);
  const items = useMemo(() => pages(cy), [cy]);
  useEffect(() => {
    const nodes = cy.nodes();
    nodes.addClass('fullscreen-title');
    fitFullscreen(cy);
    return () => { if (!cy.destroyed()) nodes.removeClass('fullscreen-title'); };
  }, [cy]);

  useEffect(() => {
    const host = layer.current!;
    const buttons = new Map(Array.from(host.children, el => [(el as HTMLElement).dataset.id, el as HTMLElement]));
    const anchors = items.map(({ id, title, node }) => ({
      id, node, width: 20 + Array.from(title).reduce((n, ch) => n + (ch.charCodeAt(0) < 128 ? 7 : 13), 0),
    }));
    const controls = host.closest('[role="dialog"]')!.querySelectorAll('[data-graph-control]');
    // 画布拖动和力导向动画只同步位置，无需每帧触发 React 重绘。
    function draw() {
      const box = host.getBoundingClientRect();
      const blocked = Array.from(controls, el => {
        const r = el.getBoundingClientRect();
        return { x: r.left - box.left, y: r.top - box.top, width: r.width, height: r.height };
      });
      const points = anchors.map(({ id, node, width }) => ({
        id, width, ...node.renderedPosition(), radius: node.renderedOuterWidth() / 2,
        priority: id === selected ? 2 : node.hasClass('labelled') ? 1 : 0,
      })).sort((a, b) => b.priority - a.priority || b.radius - a.radius);
      const visible = new Set<string>();
      for (const { id, x, y, width } of placeLabels(points, box.width, box.height, blocked)) {
        const el = buttons.get(id)!;
        // 全局按钮 transform 有回弹过渡。位置必须逐帧与节点同步。
        el.style.translate = Math.round(x) + 'px ' + Math.round(y) + 'px';
        el.style.width = width + 'px';
        visible.add(id);
      }
      for (const [id, el] of buttons) el.hidden = !visible.has(id!);
    }
    cy.on('render', draw);
    draw();
    return () => { cy.off('render', draw); };
  }, [cy, items, selected]);

  return <div ref={layer} className="pointer-events-none absolute inset-0 overflow-hidden">
    {items.map(({ id, title, node }) => (
      <button key={id} hidden data-id={id} type="button" title={title} aria-pressed={id === selected}
        className="pointer-events-auto absolute left-0 top-0 h-6 truncate rounded-md bg-surface/95 px-1.5 text-xs shadow-xs hover:text-accent aria-pressed:bg-accent-subtle aria-pressed:font-semibold aria-pressed:text-accent-strong"
        onClick={() => node.emit('tap')}>{title}</button>
    ))}
  </div>;
}

export function GraphSelection({ cy, selected, mastery, onClose }: {
  cy: Core; selected: string | null; mastery: boolean; onClose: () => void;
}) {
  const { t } = useI18n();
  const { slug } = useCurrentSubject();
  const items = useMemo(() => pages(cy), [cy]);
  const current = items.find(item => item.id === selected);
  return <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-t border-border bg-surface px-3 py-2">
    <select aria-label={t('explore.choose')} value={selected ?? ''}
      className="h-9 min-w-0 max-w-full truncate rounded-md border border-border bg-surface px-2 text-sm sm:max-w-60"
      onChange={e => cy.getElementById(e.target.value).emit('tap')}>
      <option value="" disabled>{t('explore.choose')}</option>
      {items.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
    </select>
    {!mastery && current && <>
      <strong className="max-h-24 min-w-0 overflow-auto break-words text-sm sm:max-w-md">{current.title}</strong>
      <Link href={withSubjectParam('/wiki/' + current.id, slug)} onClick={e => {
        if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) onClose();
      }} className="shrink-0 rounded-md bg-accent px-3 py-2 text-sm text-white">{t('graph.mastery.openPage')}</Link>
    </>}
  </div>;
}
