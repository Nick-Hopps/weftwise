'use client';

import type { Core } from 'cytoscape';

export interface LayoutInput {
  width: number;
  height: number;
  sizes: number[];
  edges: [number, number][];
}

/** 只传几何信息，边的端点按节点顺序编号。标题、摘要等内容留在主线程。 */
export function layoutInput(cy: Core): LayoutInput {
  const nodes = cy.nodes();
  const index = new Map(nodes.map((node, i) => [node.id(), i] as const));
  return {
    width: cy.width(),
    height: cy.height(),
    sizes: nodes.map(node => node.outerWidth()),
    edges: cy.edges().map(edge => [index.get(edge.source().id())!, index.get(edge.target().id())!]),
  };
}

/** 一次布局使用一个临时线程。浏览器不允许或加载失败时由调用方分帧完成。 */
export function layoutOffThread(cy: Core, signal: AbortSignal): Promise<Float64Array | null> {
  if (signal.aborted || typeof Worker === 'undefined') return Promise.resolve(null);
  const input = layoutInput(cy);
  return new Promise(resolve => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./cose.worker.ts', import.meta.url));
    } catch {
      resolve(null);
      return;
    }
    let finished = false;
    const finish = (xy: Float64Array | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      worker.onmessage = worker.onmessageerror = worker.onerror = null;
      worker.terminate();
      resolve(xy);
    };
    const cancel = () => finish(null);
    // 超时只限制脚本启动，避免慢设备已经算到一半又在主线程重跑。
    const timer = setTimeout(cancel, 1500);
    signal.addEventListener('abort', cancel);
    worker.onerror = worker.onmessageerror = cancel;
    worker.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === 'ready') return clearTimeout(timer);
      finish(data instanceof Float64Array && data.length === input.sizes.length * 2 && data.every(Number.isFinite)
        ? data : null);
    };
    try {
      worker.postMessage(input);
    } catch {
      cancel();
    }
  });
}
