import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PendingActionView } from '@/lib/contracts';
import { PendingActionCard } from '../pending-action-card';

vi.stubGlobal('React', React);

function imageAction(overrides: Partial<PendingActionView> = {}): PendingActionView {
  return {
    actionId: 'action-image-1',
    conversationId: 'conversation-1',
    operation: 'workflow-image-insert-start',
    status: 'pending',
    kind: 'workflow',
    preHead: 'head-1',
    summary: '为 page-a 的选中内容生成配图',
    affectedPages: [{ slug: 'page-a', action: 'update' }],
    diff: null,
    warnings: ['批准后才会生成一张图片并尝试插入正文。'],
    imageInsert: {
      selection: 'Selected **Markdown** paragraph.',
      prompt: 'Explain the write-ahead log visually.',
      alt: 'Write-ahead log sequence diagram',
      aspectRatio: '16:9',
      style: 'Editorial technical diagram',
    },
    expiresAt: '2026-07-17T00:30:00.000Z',
    operationId: null,
    jobId: null,
    error: null,
    ...overrides,
  };
}

describe('PendingActionCard image insert', () => {
  it('展示选区、prompt、alt、比例、风格与批准后生成语义', () => {
    const html = renderToStaticMarkup(React.createElement(PendingActionCard, {
      action: imageAction(),
      busy: false,
      onApprove: vi.fn(),
      onReject: vi.fn(),
    }));

    expect(html).toContain('Proposed illustration');
    expect(html).toContain('Selected **Markdown** paragraph.');
    expect(html).toContain('Explain the write-ahead log visually.');
    expect(html).toContain('Write-ahead log sequence diagram');
    expect(html).toContain('16:9');
    expect(html).toContain('Editorial technical diagram');
    expect(html).toContain('One image will be generated after approval');
  });

  it('applied 只表示后台任务已启动，不宣称图片已经插入', () => {
    const html = renderToStaticMarkup(React.createElement(PendingActionCard, {
      action: imageAction({ status: 'applied', jobId: 'image-job-1' }),
      busy: false,
      onApprove: vi.fn(),
      onReject: vi.fn(),
    }));

    expect(html).toContain('Illustration task started');
    expect(html).not.toContain('Illustration inserted');
  });
});

function researchAction(overrides: Partial<PendingActionView> = {}): PendingActionView {
  return {
    actionId: 'action-research-1',
    conversationId: 'conversation-1',
    operation: 'workflow-research-start',
    status: 'pending',
    kind: 'workflow',
    preHead: 'head-1',
    summary: '研究主题 SQLite WAL',
    affectedPages: [],
    diff: null,
    warnings: [],
    research: {
      topic: 'SQLite WAL',
      brief: '讲 WAL 的写路径、检查点与崩溃恢复。',
      webSearch: false,
      webSearchConfigured: true,
    },
    expiresAt: '2026-09-07T00:30:00.000Z',
    operationId: null,
    jobId: null,
    error: null,
    ...overrides,
  };
}

describe('PendingActionCard research brief', () => {
  it('pending 研究卡内嵌可编辑简报与联网勾选（默认不勾）', () => {
    const html = renderToStaticMarkup(React.createElement(PendingActionCard, {
      action: researchAction(),
      busy: false,
      onApprove: vi.fn(),
      onReject: vi.fn(),
    }));
    expect(html).toContain('<textarea');
    expect(html).toContain('讲 WAL 的写路径、检查点与崩溃恢复。');
    expect(html).toMatch(/type="checkbox"(?![^>]*checked)/);
    expect(html).toContain('Web search');
  });

  it('web search 未配置时勾选框禁用并提示；非 pending 状态只展示只读简报', () => {
    const notConfigured = renderToStaticMarkup(React.createElement(PendingActionCard, {
      action: researchAction({ research: { topic: 'SQLite WAL', brief: 'b', webSearch: false, webSearchConfigured: false } }),
      busy: false,
      onApprove: vi.fn(),
      onReject: vi.fn(),
    }));
    expect(notConfigured).toMatch(/type="checkbox"[^>]*disabled=""/);
    expect(notConfigured).toContain('not configured');

    const applied = renderToStaticMarkup(React.createElement(PendingActionCard, {
      action: researchAction({ status: 'applied', jobId: 'job-1' }),
      busy: false,
      onApprove: vi.fn(),
      onReject: vi.fn(),
    }));
    expect(applied).not.toContain('<textarea');
    expect(applied).toContain('讲 WAL 的写路径、检查点与崩溃恢复。');
  });
});
