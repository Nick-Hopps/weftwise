'use client';

import cytoscape from 'cytoscape';
import { computeLayoutPreset, coseOptions } from './graph-layout';
import type { LayoutInput } from './layout-thread';

self.onmessage = ({ data }: MessageEvent<LayoutInput>) => {
  const { width, height, sizes, edges } = data;
  const preset = computeLayoutPreset(sizes.length, edges.length);
  const cy = cytoscape({
    headless: true,
    styleEnabled: true,
    layout: { name: 'preset', fit: false },
    // 节点为圆形，size 已包含画布上的描边。COSE 不计入文字尺寸。
    style: [{ selector: 'node', style: { width: 'data(size)', height: 'data(size)' } }],
    elements: {
      nodes: sizes.map((size, i) => ({ data: { id: String(i), size } })),
      edges: edges.map(([source, target]) => ({ data: { source: String(source), target: String(target) } })),
    },
  });
  try {
    // 无画布实例的视口默认为 1×1。boundingBox 会额外拉伸结果，因此只提供实际宽高。
    cy.width = () => width;
    cy.height = () => height;
    cy.layout({ ...coseOptions(preset), animate: false, fit: false }).run();
    const xy = new Float64Array(sizes.length * 2);
    cy.nodes().forEach((node, i) => {
      const { x, y } = node.position();
      xy[i * 2] = x;
      xy[i * 2 + 1] = y;
    });
    self.postMessage(xy, { transfer: [xy.buffer] });
  } finally {
    cy.destroy();
  }
};
self.postMessage('ready');
