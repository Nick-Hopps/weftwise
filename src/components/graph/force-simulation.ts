/**
 * 自研轻量力导向模拟 —— 在 cose 初始布局结束后接管节点位置，
 * 提供持续的"呼吸感"与拖拽交互。纯 TS，无 React 依赖。
 */

import { prefersReducedMotion, SYSTEM_REDUCE, watchMotionChange } from '@/lib/device-appearance';
import type cytoscape from 'cytoscape';

export interface SimulationHandle {
  stop: () => void;
  /** 暂停计算并保留节点位置。下一次拖拽可以恢复。 */
  freeze: () => void;
}

export interface ForceParams {
  repulsion: number;
  idealEdgeLen: number;
}

export function startForceSimulation(cy: cytoscape.Core, params: ForceParams): SimulationHandle {
  let rafId: number | null = null;
  let grabbedNodeId: string | null = null;
  let alpha = 1;
  const ALPHA_DECAY = 0.008;
  const ALPHA_MIN = 0.001;
  const ALPHA_REHEAT = 0.25;
  const REPULSION = params.repulsion;
  const IDEAL_EDGE_LEN = params.idealEdgeLen;
  const SPRING_K = 0.01;
  const GRAVITY = 0.005;
  const VELOCITY_DECAY = 0.6;

  const reduced = window.matchMedia?.(SYSTEM_REDUCE);
  const resume = () => {
    if (prefersReducedMotion(reduced)) return;
    alpha = Math.max(alpha, ALPHA_REHEAT);
    if (rafId === null) rafId = requestAnimationFrame(tick);
  };
  const freeze = () => {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
    alpha = 0;
  };
  const onGrab = (event: cytoscape.EventObject) => {
    grabbedNodeId = event.target.id();
    resume();
  };
  const onFree = () => {
    grabbedNodeId = null;
    resume();
  };
  cy.on('grab', 'node', onGrab);
  cy.on('free', 'node', onFree);
  const unsubscribe = watchMotionChange(freeze, reduced);

  // 实例存续期间只变更样式与位置。固定拓扑只解析一次，每帧仍重新读取拖拽后的坐标。
  const nodes = cy.nodes().map(node => ({
    node, id: node.id(), x: 0, y: 0, vx: 0, vy: 0, fx: 0, fy: 0,
  }));
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges = cy.edges().map(edge => ({
    source: byId.get(edge.source().id())!,
    target: byId.get(edge.target().id())!,
  }));

  function tick() {
    rafId = null;
    if (alpha < ALPHA_MIN || prefersReducedMotion(reduced)) return;
    alpha *= 1 - ALPHA_DECAY;

    const bb = cy.extent();
    const centerX = (bb.x1 + bb.x2) / 2;
    const centerY = (bb.y1 + bb.y2) / 2;

    for (const n of nodes) {
      const position = n.node.position();
      n.x = position.x;
      n.y = position.y;
      n.fx = n.fy = 0;
    }

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 24);
        const strength = REPULSION / (dist * dist);
        const fx = (dx / dist) * strength;
        const fy = (dy / dist) * strength;
        a.fx -= fx;
        a.fy -= fy;
        b.fx += fx;
        b.fy += fy;
      }
    }

    for (const { source: s, target: t } of edges) {
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
      const displacement = dist - IDEAL_EDGE_LEN;
      const strength = SPRING_K * displacement;
      const fx = (dx / dist) * strength;
      const fy = (dy / dist) * strength;
      s.fx += fx;
      s.fy += fy;
      t.fx -= fx;
      t.fy -= fy;
    }

    cy.batch(() => {
      for (const n of nodes) {
        if (n.id === grabbedNodeId) continue;
        n.fx += (centerX - n.x) * GRAVITY;
        n.fy += (centerY - n.y) * GRAVITY;
        n.vx = (n.vx + n.fx * alpha) * VELOCITY_DECAY;
        n.vy = (n.vy + n.fy * alpha) * VELOCITY_DECAY;
        n.node.position({ x: n.x + n.vx, y: n.y + n.vy });
      }
    });

    rafId = requestAnimationFrame(tick);
  }

  resume();

  return {
    stop: () => {
      freeze();
      cy.off('grab', 'node', onGrab);
      cy.off('free', 'node', onFree);
      unsubscribe();
    },
    freeze,
  };
}
