import { describe, it, expect } from 'vitest';
import { eventLogLine, eventLogLines, lastLogError, parseJobError } from '../job-log';

describe('eventLogLine', () => {
  it('uses top-level message as the text', () => {
    expect(eventLogLine({ type: 'ingest:llm', data: { message: 'A' } }).text).toBe('A');
  });

  it('exposes the semantic tool name and removes legacy emoji from log text', () => {
    expect(eventLogLine({
      type: 'fix:tool',
      data: { message: '✏️ Editing "page-a"…', data: { tool: 'wiki_update' } },
    })).toMatchObject({
      text: 'Editing "page-a"…',
      tool: 'wiki_update',
    });
  });

  it('does not strip emoji from ordinary non-tool event messages', () => {
    expect(eventLogLine({
      type: 'ingest:complete',
      data: { message: '保留用户内容 🚀' },
    }).text).toBe('保留用户内容 🚀');
  });

  it('falls back to event.type when message is absent or empty', () => {
    expect(eventLogLine({ type: 'ingest:start', data: {} }).text).toBe('ingest:start');
    expect(eventLogLine({ type: 'job:failed', data: { message: '' } }).text).toBe('job:failed');
  });

  it('flags error events', () => {
    expect(eventLogLine({ type: 'job:failed', data: {} }).isError).toBe(true);
    expect(eventLogLine({ type: 'lint:semantic:error', data: {} }).isError).toBe(true);
    expect(eventLogLine({ type: 'ingest:start', data: {} }).isError).toBe(false);
  });

  it('classifies completion, warning, and error events for visual treatment', () => {
    expect(eventLogLine({ type: 'job:completed', data: {} }).tone).toBe('success');
    expect(eventLogLine({ type: 'fix:warn', data: {} }).tone).toBe('warning');
    expect(eventLogLine({ type: 'job:failed', data: {} }).tone).toBe('error');
    expect(eventLogLine({ type: 'fix:tool', data: {} }).tone).toBe('default');
  });

  it('每一行都带图标：tool 行用工具图标，其余行用阶段图标', () => {
    expect(eventLogLine({
      type: 'fix:tool',
      data: { message: 'Editing', data: { tool: 'wiki_update' } },
    }).icon).toBe('file-pen');
    expect(eventLogLine({ type: 'ingest:parsing', data: {} }).icon).toBe('import');
    expect(eventLogLine({ type: 'lint:scope', data: {} }).icon).toBe('scan-search');
    expect(eventLogLine({ type: 'job:completed', data: {} }).icon).toBe('circle-dot');
  });

  it('formats createdAt as HH:mm:ss and tolerates missing/invalid', () => {
    const iso = '2026-06-28T12:03:45.000Z';
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    expect(eventLogLine({ type: 't', data: { createdAt: iso } }).time)
      .toBe(`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`);
    expect(eventLogLine({ type: 't', data: {} }).time).toBe('');
    expect(eventLogLine({ type: 't', data: { createdAt: 'nonsense' } }).time).toBe('');
  });
});

describe('eventLogLines', () => {
  it('缺省失败详情只显示最近一次真实错误，忽略合成终态', () => {
    const final = { type: 'job:failed', id: 'final', data: { message: 'Summary' } };
    expect(lastLogError([final])).toBeUndefined();
    expect(lastLogError([
      { type: 'job:failed', data: { message: 'Previous' } },
      { type: 'ingest:error', data: { message: 'Latest' } },
      { type: 'ingest:warn', data: { message: 'Warning' } },
      final,
    ])).toBe('Latest');
  });

  it('omits the synthetic terminal marker while retaining persisted terminal events', () => {
    expect(eventLogLines([
      { type: 'job:completed', id: 'event-29', data: { message: 'Job completed successfully' } },
      { type: 'job:completed', id: 'final', data: {} },
    ]).map((line) => line.text)).toEqual(['Job completed successfully']);
  });
});

describe('parseJobError', () => {
  it('returns null for empty/invalid input', () => {
    expect(parseJobError(null)).toBeNull();
    expect(parseJobError(undefined)).toBeNull();
    expect(parseJobError('')).toBeNull();
    expect(parseJobError('{not json')).toBeNull();
  });

  it('returns null when no error field', () => {
    expect(parseJobError(JSON.stringify({ pagesCreated: [] }))).toBeNull();
  });

  it('extracts message and optional technical fields', () => {
    const json = JSON.stringify({
      error: {
        message: 'boom',
        stack: 'Error: boom\n  at x',
        cause: 'root cause',
        responseText: 'raw',
        finishReason: 'length',
        usage: { totalTokens: 9 },
      },
    });
    const e = parseJobError(json);
    expect(e).not.toBeNull();
    expect(e!.message).toBe('boom');
    expect(e!.stack).toContain('at x');
    expect(e!.cause).toBe('root cause');
    expect(e!.responseText).toBe('raw');
    expect(e!.finishReason).toBe('length');
    expect(e!.usage).toEqual({ totalTokens: 9 });
  });

  it('falls back message when missing', () => {
    const e = parseJobError(JSON.stringify({ error: { stack: 's' } }));
    expect(e!.message).toBe('Job failed');
  });

  it('stringifies non-string cause', () => {
    const e = parseJobError(JSON.stringify({ error: { message: 'm', cause: { code: 'E' } } }));
    expect(e!.cause).toBe(JSON.stringify({ code: 'E' }));
  });
});
