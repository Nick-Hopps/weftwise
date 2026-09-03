import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ExplainCard } from '@/lib/contracts';

Object.assign(globalThis, { React });

vi.mock('@/components/i18n-provider', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

import { ExplainCardView } from '../explain-card';

function makeCard(contentMd: string): ExplainCard {
  return {
    id: 'card-1',
    subjectId: 's1',
    pageSlug: 'page-1',
    status: 'ready',
    collapsed: false,
    quote: 'q',
    section: null,
    anchor: { start: 0, end: 1, markdown: 'p', prefix: '', suffix: '', quote: 'q', section: null },
    contentMd,
    createdAt: 'now',
    updatedAt: 'now',
  } as unknown as ExplainCard;
}

const noop = async () => {};

function renderCard(contentMd: string): string {
  return renderToStaticMarkup(
    React.createElement(ExplainCardView, {
      card: makeCard(contentMd),
      onPatch: noop,
      onRemove: noop,
    }),
  );
}

describe('ExplainCardView 正文渲染与阅读页同管线', () => {
  it('渲染 KaTeX 数学公式（$…$ 不得以原文上屏）', () => {
    const html = renderCard('体积缩放为 $\\lambda_1\\lambda_2$，即 $\\det(A)$。');
    expect(html).toContain('katex');
    expect(html).not.toContain('$\\lambda_1');
  });

  it('mermaid code fence 进入 MermaidDiagram 组件（占位容器带 data-mermaid-src）', () => {
    const html = renderCard('前置说明。\n\n```mermaid\nflowchart LR\n  A --> B\n```\n');
    expect(html).toContain('data-mermaid-src');
  });
});
