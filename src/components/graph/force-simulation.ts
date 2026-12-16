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

  const vel = new Map<string, { vx: number; vy: number }>();
  cy.nodes().forEach((n) => {
    vel.set(n.id(), { vx: 0, vy: 0 });
  });

  function tick() {
    rafId = null;
    if (alpha < ALPHA_MIN || prefersReducedMotion(reduced)) return;
    alpha *= 1 - ALPHA_DECAY;

    const nodes = cy.nodes();
    const bb = cy.extent();
    const centerX = (bb.x1 + bb.x2) / 2;
    const centerY = (bb.y1 + bb.y2) / 2;

    const forces = new Map<string, { fx: number; fy: number }>();
    nodes.forEach((n) => {
      forces.set(n.id(), { fx: 0, fy: 0 });
    });

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = b.position('x') - a.position('x');
        const dy = b.position('y') - a.position('y');
        const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 24);
        const strength = REPULSION / (dist * dist);
        const fx = (dx / dist) * strength;
        const fy = (dy / dist) * strength;
        forces.get(a.id())!.fx -= fx;
        forces.get(a.id())!.fy -= fy;
        forces.get(b.id())!.fx += fx;
        forces.get(b.id())!.fy += fy;
      }
    }

    cy.edges().forEach((edge) => {
      const s = edge.source();
      const t = edge.target();
      const dx = t.position('x') - s.position('x');
      const dy = t.position('y') - s.position('y');
      const dist = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
      const displacement = dist - IDEAL_EDGE_LEN;
      const strength = SPRING_K * displacement;
      const fx = (dx / dist) * strength;
      const fy = (dy / dist) * strength;
      forces.get(s.id())!.fx += fx;
      forces.get(s.id())!.fy += fy;
      forces.get(t.id())!.fx -= fx;
      forces.get(t.id())!.fy -= fy;
    });

    nodes.forEach((n) => {
      const f = forces.get(n.id())!;
      f.fx += (centerX - n.position('x')) * GRAVITY;
      f.fy += (centerY - n.position('y')) * GRAVITY;
    });

    nodes.forEach((n) => {
      if (n.id() === grabbedNodeId) return;
      const v = vel.get(n.id());
      if (!v) return;
      const f = forces.get(n.id())!;
      v.vx = (v.vx + f.fx * alpha) * VELOCITY_DECAY;
      v.vy = (v.vy + f.fy * alpha) * VELOCITY_DECAY;
      n.position({ x: n.position('x') + v.vx, y: n.position('y') + v.vy });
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
