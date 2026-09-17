// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '@/test/local-storage-shim';

const apiFetch = vi.fn();
vi.mock('@/lib/api-fetch', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));

vi.mock('@/components/i18n-provider', async () => {
  const { createI18n } = await import('@/lib/i18n/translator');
  return {
    useI18n: () => ({ ...createI18n('en'), setLocale: vi.fn(), isLocalePending: false }),
  };
});

import { useUIStore } from '@/stores/ui-store';
import { useResearchBriefDraft } from '../use-research-brief-draft';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('useResearchBriefDraft', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    useUIStore.getState().setCurrentSubject({ id: 'subject-1', slug: 'general' });
  });
  afterEach(cleanup);

  it('open：立即打开并标记生成中，brief 接口返回后填入 briefs[0]', async () => {
    apiFetch.mockResolvedValueOnce(jsonResponse(200, { briefs: ['讲清 Tokio 的调度模型。'] }));
    const onQueued = vi.fn();
    const { result } = renderHook(() => useResearchBriefDraft({ onQueued }));
    expect(result.current.draft).toBeNull();

    act(() => result.current.open('Rust async runtimes'));
    expect(result.current.draft).toMatchObject({ topic: 'Rust async runtimes', brief: '', generating: true });

    await waitFor(() => expect(result.current.draft?.generating).toBe(false));
    expect(result.current.draft?.brief).toBe('讲清 Tokio 的调度模型。');
    expect(apiFetch).toHaveBeenCalledWith('/api/research/brief', expect.objectContaining({ method: 'POST' }));
    const body = JSON.parse((apiFetch.mock.calls[0][1] as RequestInit).body as string);
    expect(body).toEqual({ subjectId: 'subject-1', topics: ['Rust async runtimes'] });
  });

  it('brief 接口失败：生成结束、记 generationError、文本框留空可手写', async () => {
    apiFetch.mockResolvedValueOnce(jsonResponse(502, { error: 'llm down' }));
    const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
    act(() => result.current.open('Rust async runtimes'));
    await waitFor(() => expect(result.current.draft?.generating).toBe(false));
    expect(result.current.draft?.generationError).toBeTruthy();
    expect(result.current.draft?.brief).toBe('');

    act(() => result.current.setBrief('手写的简报'));
    expect(result.current.draft?.brief).toBe('手写的简报');
  });

  it('过期响应丢弃：先 open A 再 open B，A 的响应后到不覆盖 B；close 后到的响应也不复活弹窗', async () => {
    const a = deferred<Response>();
    const b = deferred<Response>();
    apiFetch.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
    act(() => result.current.open('A'));
    act(() => result.current.open('B'));
    await act(async () => { b.resolve(jsonResponse(200, { briefs: ['B 的简报'] })); await b.promise; });
    await waitFor(() => expect(result.current.draft?.brief).toBe('B 的简报'));
    await act(async () => { a.resolve(jsonResponse(200, { briefs: ['A 的简报'] })); await a.promise; });
    expect(result.current.draft?.brief).toBe('B 的简报');
    expect(result.current.draft?.topic).toBe('B');

    const c = deferred<Response>();
    apiFetch.mockReturnValueOnce(c.promise);
    act(() => result.current.open('C'));
    act(() => result.current.close());
    expect(result.current.draft).toBeNull();
    await act(async () => { c.resolve(jsonResponse(200, { briefs: ['C 的简报'] })); await c.promise; });
    expect(result.current.draft).toBeNull();
  });

  it('confirm 成功：POST /api/ingest 带 prompt/topic/subjectId，回调 onQueued 并关闭弹窗', async () => {
    apiFetch
      .mockResolvedValueOnce(jsonResponse(200, { briefs: ['生成的简报'] }))
      .mockResolvedValueOnce(jsonResponse(202, { jobId: 'job-1', sourceId: 'src-1' }));
    const onQueued = vi.fn();
    const { result } = renderHook(() => useResearchBriefDraft({ onQueued }));
    act(() => result.current.open('Rust async runtimes'));
    await waitFor(() => expect(result.current.draft?.generating).toBe(false));
    act(() => result.current.setBrief('用户改过的简报 '));

    await act(async () => { await result.current.confirm(); });
    expect(apiFetch).toHaveBeenLastCalledWith('/api/ingest', expect.objectContaining({ method: 'POST' }));
    const body = JSON.parse((apiFetch.mock.calls[1][1] as RequestInit).body as string);
    expect(body).toEqual({ subjectId: 'subject-1', prompt: '用户改过的简报', topic: 'Rust async runtimes' });
    expect(onQueued).toHaveBeenCalledWith({ jobId: 'job-1', topic: 'Rust async runtimes' });
    expect(result.current.draft).toBeNull();
  });

  it('confirm 失败：弹窗保持打开、confirmError 带服务端 error、confirming 复位；不回调 onQueued', async () => {
    apiFetch
      .mockResolvedValueOnce(jsonResponse(200, { briefs: ['生成的简报'] }))
      .mockResolvedValueOnce(jsonResponse(400, { error: '"topic" must be at most 500 characters' }));
    const onQueued = vi.fn();
    const { result } = renderHook(() => useResearchBriefDraft({ onQueued }));
    act(() => result.current.open('Rust async runtimes'));
    await waitFor(() => expect(result.current.draft?.generating).toBe(false));
    await act(async () => { await result.current.confirm(); });
    expect(onQueued).not.toHaveBeenCalled();
    expect(result.current.draft).toMatchObject({
      confirming: false,
      confirmError: '"topic" must be at most 500 characters',
      brief: '生成的简报',
    });
  });

  it('生成中或简报为空时 confirm 是 no-op', async () => {
    const pending = deferred<Response>();
    apiFetch.mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
    act(() => result.current.open('X'));
    await act(async () => { await result.current.confirm(); });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve(jsonResponse(200, { briefs: [''] })); await pending.promise; });
    await waitFor(() => expect(result.current.draft?.generating).toBe(false));
    await act(async () => { await result.current.confirm(); });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});
