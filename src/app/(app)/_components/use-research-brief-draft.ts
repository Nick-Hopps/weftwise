'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';
import { useI18n } from '@/components/i18n-provider';
import { useUIStore } from '@/stores/ui-store';

/** 采集页「研究主题」Tab 的提示词弹窗状态；null = 弹窗关闭。 */
export interface ResearchBriefDraft {
  topic: string;
  brief: string;
  generating: boolean;
  generationError: string | null;
  confirming: boolean;
  confirmError: string | null;
}

export interface UseResearchBriefDraftOptions {
  /** prompt ingest 已入队；由采集页把 job 接进任务列表并切到实时视图。 */
  onQueued: (queued: { jobId: string; topic: string }) => void;
}

/**
 * 采集页专用的「生成 → 编辑 → 确认」三步；刻意不与 health-view 的 `openBriefDialog` 共用——
 * 那份绑着 finding、sessionStorage、批量行内状态与 origin 校验，采集页一个都不需要。
 * 不勾联网是这里唯一的路：确认即 `POST /api/ingest` 的 prompt 分支。
 */
export function useResearchBriefDraft({ onQueued }: UseResearchBriefDraftOptions) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<ResearchBriefDraft | null>(null);
  /** 生成代数：open / close 都递增，过期的 brief 响应据此丢弃。 */
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const open = useCallback((rawTopic: string) => {
    const topic = rawTopic.trim();
    if (!topic) return;
    const generation = ++generationRef.current;
    setDraft({ topic, brief: '', generating: true, generationError: null, confirming: false, confirmError: null });
    void (async () => {
      try {
        const subjectId = useUIStore.getState().currentSubjectId;
        const res = await apiFetch('/api/research/brief', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(subjectId ? { subjectId, topics: [topic] } : { topics: [topic] }),
        });
        if (!res.ok) throw new Error(`brief ${res.status}`);
        const json = (await res.json()) as { briefs?: unknown };
        const brief = Array.isArray(json.briefs) && typeof json.briefs[0] === 'string' ? json.briefs[0] : '';
        if (generationRef.current !== generation) return;
        // 用户在生成期间已开始手写：不覆盖
        setDraft((current) => current ? { ...current, brief: current.brief || brief, generating: false } : current);
      } catch (error) {
        if (generationRef.current !== generation) return;
        setDraft((current) => current
          ? { ...current, generating: false, generationError: error instanceof Error ? error.message : 'brief-generation-failed' }
          : current);
      }
    })();
  }, []);

  const close = useCallback(() => {
    generationRef.current += 1;
    setDraft(null);
  }, []);

  const setBrief = useCallback((brief: string) => {
    setDraft((current) => current ? { ...current, brief, confirmError: null } : current);
  }, []);

  const draftRef = useRef(draft);
  draftRef.current = draft;

  const confirm = useCallback(async (): Promise<void> => {
    const current = draftRef.current;
    if (!current || current.generating || current.confirming) return;
    const brief = current.brief.trim();
    if (!brief) return;
    const generation = generationRef.current;
    setDraft({ ...current, confirming: true, confirmError: null });
    let failure: string | null = null;
    let jobId: string | null = null;
    try {
      const subjectId = useUIStore.getState().currentSubjectId;
      const res = await apiFetch('/api/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subjectId
          ? { subjectId, prompt: brief, topic: current.topic }
          : { prompt: brief, topic: current.topic }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        failure = json.error ?? t('ingest.error.submitStatus', { status: res.status });
      } else {
        const json = (await res.json()) as { jobId?: string };
        if (typeof json.jobId === 'string' && json.jobId) jobId = json.jobId;
        else failure = t('ingest.error.briefConfirm');
      }
    } catch (error) {
      failure = error instanceof Error && error.message ? error.message : t('ingest.error.briefConfirm');
    }
    // 弹窗在请求期间被关闭或重开：这次确认的结果不再属于当前弹窗
    if (!mountedRef.current || generationRef.current !== generation) return;
    if (jobId) {
      generationRef.current += 1;
      setDraft(null);
      onQueued({ jobId, topic: current.topic });
      return;
    }
    setDraft((latest) => latest ? { ...latest, confirming: false, confirmError: failure } : latest);
  }, [onQueued, t]);

  return { draft, open, close, setBrief, confirm };
}
