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
import { readPendingTopic, readStoredBrief, writeStoredBrief } from '@/lib/research-brief-storage';

const SUBJECT = 'subject-1';
const stored = (topic: string) => readStoredBrief(SUBJECT, { kind: 'topic', topic })?.brief ?? null;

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
    window.sessionStorage.clear();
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

  it.each(['    pass', '    value = 0.004\n    print(value)\n', '---\n字段 42\n---\n说明  '])(
    'confirm 保留缩进和多行简报的尾部空白 %#', async brief => {
      apiFetch
        .mockResolvedValueOnce(jsonResponse(200, { briefs: ['简报'] }))
        .mockResolvedValueOnce(jsonResponse(202, { jobId: 'job-2', sourceId: 'src-2' }));
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('实验'));
      await waitFor(() => expect(result.current.draft?.generating).toBe(false));
      act(() => result.current.setBrief(brief));
      await act(async () => { await result.current.confirm(); });
      expect(JSON.parse((apiFetch.mock.calls[1][1] as RequestInit).body as string).prompt).toBe(brief);
    },
  );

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

  describe('暂存', () => {
    it('生成完成即暂存；关闭后同一主题再 open 直接显示暂存内容、不再请求', async () => {
      apiFetch.mockResolvedValueOnce(jsonResponse(200, { briefs: ['第一份简报'] }));
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('Tokio'));
      await waitFor(() => expect(result.current.draft?.generating).toBe(false));
      expect(stored('Tokio')).toBe('第一份简报');
      expect(readPendingTopic(SUBJECT)).toBe('Tokio');

      act(() => result.current.close());
      act(() => result.current.open(' tokio '));
      expect(result.current.draft).toMatchObject({ brief: '第一份简报', generating: false });
      expect(apiFetch).toHaveBeenCalledTimes(1);
    });

    it('编辑即写入暂存；清空则移除暂存', async () => {
      apiFetch.mockResolvedValueOnce(jsonResponse(200, { briefs: ['生成的'] }));
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('编辑主题'));
      await waitFor(() => expect(result.current.draft?.generating).toBe(false));
      act(() => result.current.setBrief('改过的'));
      expect(stored('编辑主题')).toBe('改过的');
      act(() => result.current.setBrief('   '));
      expect(stored('编辑主题')).toBeNull();
    });

    it('生成中关闭：弹窗不复活，但结果落暂存，再 open 不发第二次请求', async () => {
      const pending = deferred<Response>();
      apiFetch.mockReturnValueOnce(pending.promise);
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('后台主题'));
      act(() => result.current.close());
      await act(async () => { pending.resolve(jsonResponse(200, { briefs: ['后台跑完的'] })); await pending.promise; });
      await waitFor(() => expect(stored('后台主题')).toBe('后台跑完的'));
      expect(result.current.draft).toBeNull();

      act(() => result.current.open('后台主题'));
      expect(result.current.draft).toMatchObject({ brief: '后台跑完的', generating: false });
      expect(apiFetch).toHaveBeenCalledTimes(1);
    });

    it('生成中关闭后立刻重开同一主题：接上在途请求，只发一次，完成后填入', async () => {
      const pending = deferred<Response>();
      apiFetch.mockReturnValueOnce(pending.promise);
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('在途主题'));
      act(() => result.current.close());
      act(() => result.current.open('在途主题'));
      expect(result.current.draft?.generating).toBe(true);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      await act(async () => { pending.resolve(jsonResponse(200, { briefs: ['同一份'] })); await pending.promise; });
      await waitFor(() => expect(result.current.draft?.brief).toBe('同一份'));
      expect(stored('在途主题')).toBe('同一份');
    });

    it('组件卸载后才回来的生成结果同样暂存', async () => {
      const pending = deferred<Response>();
      apiFetch.mockReturnValueOnce(pending.promise);
      const { result, unmount } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('离开主题'));
      unmount();
      await act(async () => { pending.resolve(jsonResponse(200, { briefs: ['离开后到的'] })); await pending.promise; });
      await waitFor(() => expect(stored('离开主题')).toBe('离开后到的'));
    });

    it('生成期间手写的内容不被生成结果覆盖（弹窗与暂存都是手写版）', async () => {
      const pending = deferred<Response>();
      apiFetch.mockReturnValueOnce(pending.promise);
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('手写主题'));
      act(() => result.current.setBrief('我自己写的'));
      await act(async () => { pending.resolve(jsonResponse(200, { briefs: ['模型写的'] })); await pending.promise; });
      await waitFor(() => expect(result.current.draft?.generating).toBe(false));
      expect(result.current.draft?.brief).toBe('我自己写的');
      expect(stored('手写主题')).toBe('我自己写的');
    });

    it('生成失败与空结果不暂存', async () => {
      apiFetch
        .mockResolvedValueOnce(jsonResponse(502, { error: 'down' }))
        .mockResolvedValueOnce(jsonResponse(200, { briefs: [''] }));
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('失败主题'));
      await waitFor(() => expect(result.current.draft?.generating).toBe(false));
      expect(stored('失败主题')).toBeNull();
      act(() => result.current.close());
      act(() => result.current.open('失败主题'));
      await waitFor(() => expect(result.current.draft?.generating).toBe(false));
      expect(apiFetch).toHaveBeenCalledTimes(2);
      expect(stored('失败主题')).toBeNull();
    });

    it('regenerate：重新请求，成功后覆盖弹窗文本与暂存', async () => {
      writeStoredBrief(SUBJECT, { kind: 'topic', topic: '重生成' }, { brief: '旧的', generatedAt: 'x' });
      const pending = deferred<Response>();
      apiFetch.mockReturnValueOnce(pending.promise);
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('重生成'));
      expect(apiFetch).not.toHaveBeenCalled();
      act(() => result.current.regenerate());
      expect(result.current.draft).toMatchObject({ brief: '旧的', generating: true });
      await act(async () => { pending.resolve(jsonResponse(200, { briefs: ['新的'] })); await pending.promise; });
      await waitFor(() => expect(result.current.draft?.generating).toBe(false));
      expect(result.current.draft?.brief).toBe('新的');
      expect(stored('重生成')).toBe('新的');
    });

    it('regenerate 失败或返回空：原文与暂存保留，记 generationError', async () => {
      writeStoredBrief(SUBJECT, { kind: 'topic', topic: '重生成失败' }, { brief: '旧的', generatedAt: 'x' });
      apiFetch
        .mockResolvedValueOnce(jsonResponse(502, { error: 'down' }))
        .mockResolvedValueOnce(jsonResponse(200, { briefs: ['  '] }));
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('重生成失败'));
      for (let round = 0; round < 2; round += 1) {
        act(() => result.current.regenerate());
        await waitFor(() => expect(result.current.draft?.generating).toBe(false));
        expect(result.current.draft?.brief).toBe('旧的');
        expect(result.current.draft?.generationError).toBeTruthy();
        expect(stored('重生成失败')).toBe('旧的');
      }
    });

    it('regenerate 在途时关闭：视为放弃，迟到的结果不覆盖暂存，也不覆盖重开后的修改', async () => {
      writeStoredBrief(SUBJECT, { kind: 'topic', topic: '放弃重生成' }, { brief: '旧的', generatedAt: 'x' });
      const pending = deferred<Response>();
      apiFetch.mockReturnValueOnce(pending.promise);
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('放弃重生成'));
      act(() => result.current.regenerate());
      act(() => result.current.close());
      act(() => result.current.open('放弃重生成'));
      expect(result.current.draft).toMatchObject({ brief: '旧的', generating: false });
      act(() => result.current.setBrief('我改的'));
      await act(async () => { pending.resolve(jsonResponse(200, { briefs: ['迟到的新版'] })); await pending.promise; });
      await act(async () => { await Promise.resolve(); });
      expect(result.current.draft?.brief).toBe('我改的');
      expect(stored('放弃重生成')).toBe('我改的');
    });

    it('confirm 成功清掉暂存的提示词与主题；confirm 失败保留', async () => {
      apiFetch
        .mockResolvedValueOnce(jsonResponse(200, { briefs: ['要提交的'] }))
        .mockResolvedValueOnce(jsonResponse(500, { error: 'boom' }))
        .mockResolvedValueOnce(jsonResponse(202, { jobId: 'job-9' }));
      const { result } = renderHook(() => useResearchBriefDraft({ onQueued: vi.fn() }));
      act(() => result.current.open('提交主题'));
      await waitFor(() => expect(result.current.draft?.generating).toBe(false));
      await act(async () => { await result.current.confirm(); });
      expect(stored('提交主题')).toBe('要提交的');
      expect(readPendingTopic(SUBJECT)).toBe('提交主题');
      await act(async () => { await result.current.confirm(); });
      expect(stored('提交主题')).toBeNull();
      expect(readPendingTopic(SUBJECT)).toBeNull();
    });
  });
});
