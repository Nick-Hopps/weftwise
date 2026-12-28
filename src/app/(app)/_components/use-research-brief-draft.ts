'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-fetch';
import { useI18n } from '@/components/i18n-provider';
import { useUIStore } from '@/stores/ui-store';
import {
  briefStorageKey,
  clearPendingTopic,
  clearStoredBrief,
  readStoredBrief,
  writePendingTopic,
  writeStoredBrief,
  type BriefRef,
} from '@/lib/research-brief-storage';

type TopicBriefRef = Extract<BriefRef, { kind: 'topic' }>;

/** store 尚未 bootstrap 出 subject 时的暂存键占位。 */
export const NO_SUBJECT_SCOPE = '_';

export function briefStorageScope(subjectId: string | null): string {
  return subjectId ?? NO_SUBJECT_SCOPE;
}

/**
 * 同一主题在途的生成请求（模块级：组件卸载后回来也能接上）。生成中关闭再打开时不发第二次——
 * 否则两份响应先后落地，弹窗显示的与暂存的可能不是同一份。
 */
const inflightBriefs = new Map<string, Promise<string>>();

function requestBrief(subjectId: string | null, topic: string): Promise<string> {
  const key = briefStorageKey(briefStorageScope(subjectId), { kind: 'topic', topic });
  const existing = inflightBriefs.get(key);
  if (existing) return existing;
  const request = (async () => {
    const res = await apiFetch('/api/research/brief', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(subjectId ? { subjectId, topics: [topic] } : { topics: [topic] }),
    });
    if (!res.ok) throw new Error(`brief ${res.status}`);
    const json = (await res.json()) as { briefs?: unknown };
    return Array.isArray(json.briefs) && typeof json.briefs[0] === 'string' ? json.briefs[0] : '';
  })().finally(() => {
    inflightBriefs.delete(key);
  });
  inflightBriefs.set(key, request);
  return request;
}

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
  onDetachedSuccess?: () => void;
  onQueued: (queued: { jobId: string; topic: string }) => void;
}

/**
 * 采集页专用的「生成 → 编辑 → 确认」三步；刻意不与 health-view 的 `openBriefDialog` 共用——
 * 那份绑着 finding、sessionStorage、批量行内状态与 origin 校验，采集页一个都不需要。
 * 不勾联网是这里唯一的路：确认即 `POST /api/ingest` 的 prompt 分支。
 *
 * 提示词按 subject + 主题暂存在 sessionStorage（2026-12-02）：关弹窗、切页面、刷新都能取回，
 * 确认入队后清掉。暂存与界面是两件事——`generationRef` 只管「响应还写不写回弹窗」，
 * 生成结果无论弹窗是否还在都会暂存。
 */
export function useResearchBriefDraft({ onQueued, onDetachedSuccess }: UseResearchBriefDraftOptions) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<ResearchBriefDraft | null>(null);
  /** 界面代数：open / close / regenerate 都递增，过期的 brief 响应不再写回弹窗（但仍暂存）。 */
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  /** 当前弹窗对应的暂存位置；subject 取 open 时的值，中途切 subject 不串写。 */
  const originRef = useRef<{ scope: string; subjectId: string | null; ref: TopicBriefRef } | null>(null);

  const generate = useCallback((mode: 'initial' | 'regenerate') => {
    const origin = originRef.current;
    if (!origin) return;
    const generation = ++generationRef.current;
    const isCurrent = () => mountedRef.current && generationRef.current === generation;
    void (async () => {
      try {
        const brief = await requestBrief(origin.subjectId, origin.ref.topic);
        const usable = brief.trim().length > 0;
        if (mode === 'regenerate' && !usable) throw new Error('brief-generation-empty');
        // 首次生成：暂存不看弹窗是否还在，但不覆盖已有内容（用户生成期间手写的那份）。
        // 重新生成：只在弹窗仍属于这次请求时覆盖——关闭即放弃。否则重开时弹窗显示旧文、
        // 迟到的结果却改写暂存，两边不是同一份，还会吞掉重开后的修改。
        const overwrite = mode === 'regenerate'
          ? isCurrent()
          : usable && !readStoredBrief(origin.scope, origin.ref)?.brief.trim();
        if (overwrite) {
          writeStoredBrief(origin.scope, origin.ref, { brief, generatedAt: new Date().toISOString() });
        }
        if (!isCurrent()) return;
        setDraft((current) => current
          ? { ...current, brief: mode === 'regenerate' ? brief : current.brief || brief, generating: false }
          : current);
      } catch (error) {
        if (!isCurrent()) return;
        setDraft((current) => current
          ? { ...current, generating: false, generationError: error instanceof Error ? error.message : 'brief-generation-failed' }
          : current);
      }
    })();
  }, []);

  const open = useCallback((rawTopic: string, target?: string) => {
    const topic = rawTopic.trim();
    if (!topic) return;
    const workspace = useUIStore.getState().currentSubjectId;
    const subjectId = target ?? workspace;
    const scope = target && target !== workspace
      ? JSON.stringify([workspace, target]) : briefStorageScope(subjectId);
    const ref: TopicBriefRef = { kind: 'topic', topic };
    originRef.current = { scope, subjectId, ref };
    writePendingTopic(scope, topic);
    const stored = readStoredBrief(scope, ref)?.brief ?? '';
    if (stored.trim()) {
      generationRef.current += 1;
      setDraft({ topic, brief: stored, generating: false, generationError: null, confirming: false, confirmError: null });
      return;
    }
    setDraft({ topic, brief: '', generating: true, generationError: null, confirming: false, confirmError: null });
    generate('initial');
  }, [generate]);

  const close = useCallback(() => {
    generationRef.current += 1;
    setDraft(null);
  }, []);

  const setBrief = useCallback((brief: string) => {
    const origin = originRef.current;
    if (origin) {
      if (brief.trim()) writeStoredBrief(origin.scope, origin.ref, { brief, generatedAt: new Date().toISOString() });
      else clearStoredBrief(origin.scope, origin.ref);
    }
    setDraft((current) => current ? { ...current, brief, confirmError: null } : current);
  }, []);

  const draftRef = useRef(draft);
  draftRef.current = draft;

  /** 重新调模型：原文留在框里直到新的一份到手，失败则原样保留。 */
  const regenerate = useCallback(() => {
    const current = draftRef.current;
    if (!current || current.generating || current.confirming) return;
    setDraft({ ...current, generating: true, generationError: null });
    generate('regenerate');
  }, [generate]);

  const confirm = useCallback(async (): Promise<void> => {
    const current = draftRef.current;
    if (!current || current.generating || current.confirming) return;
    // 单行简报沿用末尾空格清理，不能用 trim() 删除首行缩进或多行简报末尾的换行。
    const brief = current.brief.includes('\n') ? current.brief : current.brief.replace(/ +$/, '');
    if (!brief.trim()) return;
    const generation = generationRef.current;
    const origin = originRef.current;
    setDraft({ ...current, confirming: true, confirmError: null });
    let failure: string | null = null;
    let jobId: string | null = null;
    try {
      const subjectId = origin?.subjectId;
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
    // job 已入队：草稿使命结束。先于下面的归属判断——组件已卸载也要清，回来不该再看到这份
    if (jobId && origin) {
      clearStoredBrief(origin.scope, origin.ref);
      clearPendingTopic(origin.scope);
      if (!mountedRef.current) onDetachedSuccess?.();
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
  }, [onQueued, onDetachedSuccess, t]);

  return { draft, open, close, setBrief, regenerate, confirm };
}
