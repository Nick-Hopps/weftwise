import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { IngestTaskSwitcher } from '../ingest-task-switcher';
import type { IngestTask } from '@/lib/ingest-task-list';

const tasks: IngestTask[] = [
  {
    id: 'job-a',
    sourceName: 'architecture.md',
    queueStatus: 'running',
    createdAt: '2026-07-15T00:00:00.000Z',
    checkpointProgress: null,
  },
  {
    id: 'job-b',
    sourceName: 'https://example.com/reference',
    queueStatus: 'pending',
    createdAt: '2026-07-15T00:00:01.000Z',
    checkpointProgress: null,
  },
  {
    id: 'job-c',
    sourceName: 'broken.pdf',
    queueStatus: 'failed',
    createdAt: '2026-07-15T00:00:02.000Z',
    checkpointProgress: null,
  },
];

describe('IngestTaskSwitcher', () => {
  it('展示全部任务、状态和当前选中任务', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        IngestTaskSwitcher,
        {
          tasks,
          selectedId: 'job-b',
          onAdd: () => undefined,
          onSelect: () => undefined,
          error: '1 URL could not be queued',
        },
        React.createElement('div', null, 'Selected task detail'),
      ),
    );

    expect(html).toContain('3 sources');
    expect(html).toContain('architecture.md');
    expect(html).toContain('https://example.com/reference');
    expect(html).toContain('broken.pdf');
    expect(html).toContain('Running');
    expect(html).toContain('Queued');
    expect(html).toContain('Failed');
    expect(html).toContain('1 URL could not be queued');
    expect(html).toContain('Selected task detail');
    expect(html).toMatch(/role="tab" aria-selected="true"[^>]*>.*https:\/\/example\.com\/reference/);
  });
});

describe('IngestTaskSwitcher 单任务收紧', () => {
  it('单任务不渲染多任务切换栏，仍保留归档目标、继续添加与错误', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        IngestTaskSwitcher,
        {
          tasks: [tasks[0]],
          selectedId: 'job-a',
          onAdd: () => undefined,
          onSelect: () => undefined,
          error: 'Upload failed',
          target: React.createElement('span', null, 'Filing into Demo'),
        },
        React.createElement('div', null, 'Selected task detail'),
      ),
    );

    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain('role="tab"');
    expect(html).toContain('Filing into Demo');
    expect(html).toContain('Add more');
    expect(html).toContain('Upload failed');
    expect(html).toContain('Selected task detail');
  });

  it('单任务已完成时提供继续采集按钮', () => {
    const html = renderToStaticMarkup(
      React.createElement(IngestTaskSwitcher, {
        tasks: [{ ...tasks[0], queueStatus: 'completed' }],
        selectedId: 'job-a',
        onAdd: () => undefined,
        onSelect: () => undefined,
      }),
    );

    expect(html).not.toContain('role="tablist"');
    expect(html).toContain('Ingest another');
  });
});
