'use client';

import { useEffect, useMemo, useRef } from 'react';
import type { Core } from 'cytoscape';
import { fitFullscreen, placeLabels } from './label-placement';

function pages(cy: Core) {
  return cy.nodes().map((node) => ({
    id: node.id(),
    title: String(node.data('label')),
    node,
  }));
}

export function GraphLabels({ cy, selected }: { cy: Core; selected?: string }) {
  const layer = useRef<HTMLDivElement>(null);
  const items = useMemo(() => pages(cy), [cy]);
  useEffect(() => {
    const nodes = cy.nodes();
    nodes.addClass('fullscreen-title');
    // 右侧节点列表和图例与标题同帧挂载，初始布局使用的画布尺寸已经失效。
    cy.resize();
    fitFullscreen(cy);
    return () => {
      if (!cy.destroyed()) nodes.removeClass('fullscreen-title');
    };
  }, [cy]);

  useEffect(() => {
    const host = layer.current!;
    const buttons = new Map(
      Array.from(host.children, (el) => [(el as HTMLElement).dataset.id, el as HTMLElement]),
    );
    const anchors = items.map(({ id, title, node }) => ({
      id,
      node,
      width: 20 + Array.from(title).reduce((n, ch) => n + (ch.charCodeAt(0) < 128 ? 7 : 13), 0),
    }));
    const controls = host.closest('[role="dialog"]')!.querySelectorAll('[data-graph-control]');
    // 画布拖动和力导向动画只同步位置，无需每帧触发 React 重绘。
    function draw() {
      const box = host.getBoundingClientRect();
      const blocked = Array.from(controls, (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left - box.left, y: r.top - box.top, width: r.width, height: r.height };
      });
      const points = anchors
        .map(({ id, node, width }) => ({
          id,
          width,
          ...node.renderedPosition(),
          radius: node.renderedOuterWidth() / 2,
          priority: id === selected ? 2 : node.hasClass('labelled') ? 1 : 0,
        }))
        .sort((a, b) => b.priority - a.priority || b.radius - a.radius);
      const visible = new Set<string>();
      for (const { id, x, y, width } of placeLabels(points, box.width, box.height, blocked)) {
        const el = buttons.get(id)!;
        // 全局按钮 transform 有回弹过渡。位置必须逐帧与节点同步。
        const translate = Math.round(x) + 'px ' + Math.round(y) + 'px';
        if (el.style.translate !== translate) el.style.translate = translate;
        if (el.style.width !== width + 'px') el.style.width = width + 'px';
        visible.add(id);
      }
      for (const [id, el] of buttons) {
        const hidden = !visible.has(id!);
        if (el.hidden !== hidden) el.hidden = hidden;
      }
    }
    cy.on('render', draw);
    draw();
    return () => {
      cy.off('render', draw);
    };
  }, [cy, items, selected]);

  return (
    <div ref={layer} className="pointer-events-none absolute inset-0 overflow-hidden">
      {items.map(({ id, title, node }) => (
        <button
          key={id}
          hidden
          data-id={id}
          type="button"
          title={title}
          aria-pressed={id === selected}
          className="pointer-events-auto absolute left-0 top-0 h-6 truncate rounded-md bg-surface/95 px-1.5 text-xs shadow-xs hover:text-accent aria-pressed:bg-accent-subtle aria-pressed:font-semibold aria-pressed:text-accent-strong"
          onClick={() => node.emit('tap')}
        >
          {title}
        </button>
      ))}
    </div>
  );
}
