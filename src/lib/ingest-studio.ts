import type { CheckpointProgress, IngestPreviewPage, JobStreamEvent } from './contracts';
import { SYNTHETIC_FINAL_ID } from '@/hooks/job-stream-logic';
import type { TranslationFunction } from './i18n/translator';
import { verificationMessage } from './ingest-verification';
import { phaseIndexForEvent } from './ingest-phase';

export function payload(e: JobStreamEvent) {
  return (e.data.data ?? {}) as Record<string, unknown>;
}

export function ingestRetryLabel(
  events: JobStreamEvent[],
  progress: CheckpointProgress | null,
  t: TranslationFunction,
) {
  const start = events.findLast((e) => e.type === 'ingest:start');
  const kind = start && payload(start).sourceKind;
  // 单网页每次重新抓取成功后都会清空旧断点，多源任务使用已保存的正文。
  if (kind === 'url') return t('ingest.refetchRetry');
  if (!progress || (kind !== 'raw' && kind !== 'multi' && kind !== 'prompt')) return t('common.retry');
  return progress.totalPages
    ? t('ingest.resumeProgress', { written: progress.writerPages, total: progress.totalPages })
    : t('ingest.resume');
}

export function attemptEvents(events: JobStreamEvent[], attempt?: number) {
  const retry = events.findLastIndex((e) => e.type === 'job:retrying' || e.type === 'ingest:start');
  const current = events.slice(Math.max(0, retry)).filter((e) => e.id !== SYNTHETIC_FINAL_ID);
  // 重领后若在 start 前就失败，事件流中可能只剩上轮阶段和新错误。
  if (attempt !== undefined) {
    const signal = current.findLast((e) =>
      e.type === 'ingest:start' || e.type === 'ingest:planning' || e.type === 'ingest:chunking',
    );
    if (signal) {
      if ((payload(signal).attempt ?? 1) !== attempt) return [];
    } else if (attempt > 1 && current.at(-1)?.type !== 'job:retrying') {
      // 旧日志可能被裁剪到只剩孤立小节，排队回执之外不能将其归到这一轮。
      return [];
    }
  }
  return current;
}

export function visibleIngestSteps(current: JobStreamEvent[], phase: number, running: boolean) {
  const plan = current.find((e) => e.type === 'ingest:planning');
  const augment = plan && payload(plan).augment;
  const observed = new Set(current.map(phaseIndexForEvent));
  return (i: number) => {
    if (i !== 3 && i !== 4) return true;
    if (typeof augment === 'boolean') return augment;
    return observed.has(i) || (running && phase < i);
  };
}

// 跨尝试只接受编排器确认复用的核查稿。URL 重抓、重写或新的核查尝试切断继承。
export function verificationFor(events: JobStreamEvent[], slug: string) {
  let reused = false;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === 'ingest:url-refreshed') return;
    if (!reused && (e.type === 'job:retrying' || e.type === 'ingest:start')) return;
    const data = payload(e);
    if (data.slug !== slug) continue;
    if (e.type === 'ingest:verify') return e;
    if (e.type === 'ingest:reused' && data.stage === 'verifier-page') reused = true;
    if (e.type === 'ingest:working' || (e.type === 'ingest:saved' && data.stage !== 'verifier-page')) return;
  }
}

export function pageState(page: IngestPreviewPage, activity: JobStreamEvent | undefined, t: TranslationFunction) {
  const { stage, saved, total } = page;
  if (stage === 'published') return t(page.update ? 'studio.updated' : 'studio.created');
  if (activity?.type === 'ingest:waiting-page') return t('studio.waitingPage');
  if (activity?.type === 'ingest:working') {
    const key = payload(activity).stage;
    if (key === 'enricher-page') return t('studio.enrich');
    if (key === 'verifier-page') return t('studio.review');
    if (key === 'writer-page' && !total) return t('studio.writing');
  }
  if (total) return t('studio.sections', { saved, total });
  if (stage === 'planned') return t(page.update ? 'studio.update' : 'studio.new');
  if (stage === 'sections') return t('studio.pending');
  return t(`studio.${stage}`);
}

export function activityText(
  event: JobStreamEvent,
  pages: Map<string, IngestPreviewPage>,
  t: TranslationFunction,
) {
  const data = payload(event);
  const page = pages.get(String(data.slug));
  const title = page?.title ?? String(data.slug ?? '');
  const phase = phaseIndexForEvent(event);
  switch (event.type) {
    case 'job:retrying':
      return t(data.authenticated ? 'studio.authQueued' : data.manual ? 'studio.manualQueued' : 'studio.retry');
    case 'ingest:chunking':
      if (typeof data.chunkCount === 'number') return t('studio.chunks', { count: data.chunkCount });
      break;
    case 'ingest:summarized':
      return t('studio.summarized', { saved: Number(data.saved), total: Number(data.total) });
    case 'ingest:planned':
      return t('studio.planned', { count: Number(data.total) });
    case 'ingest:waiting-page':
      return title + ' · ' + t('studio.waitingPage');
    case 'ingest:working':
      return title + ' · ' + t(phase === 2 ? 'studio.writing' : phase === 3 ? 'studio.enrich' : 'studio.review');
    case 'ingest:outline':
      return t('studio.outlineReady', { title });
    case 'ingest:section':
      return t('studio.finishedSection', { title: String(data.heading || title) });
    case 'ingest:saved':
      return (
        title +
        ' · ' +
        t(
          phase === 2
            ? 'studio.draft'
            : phase === 4
              ? 'studio.reviewed'
              : data.stage === 'figure-page'
                ? 'studio.illustrated'
                : 'studio.enriched',
        )
      );
    case 'ingest:verify':
      return verificationMessage({ ...data, slug: title }, t) ?? String(event.data.message ?? '');
    case 'ingest:figure':
      if (data.outcome === 'passed' || data.outcome === 'degraded')
        return t(data.outcome === 'passed' ? 'studio.figure' : 'studio.fallback', {
          title: String(data.caption || title),
        });
      return;
    case 'ingest:saving':
      return t('studio.saving');
    case 'ingest:planning':
      return t(data.path === 'map-reduce' ? 'studio.chunking' : 'ingest.phase.planning');
    case 'ingest:parsing':
      return t('ingest.phase.parsing');
    case 'ingest:resuming':
      return t('ingest.resume');
    case 'agent:run-started':
      if (data.skillId === 'ingest-planner') return t('ingest.phase.planning');
      return;
    case 'ingest:committing':
      if (Array.isArray(data.pagesCreated)) return t('ingest.phase.committing');
      break;
    case 'job:completed':
      if (event.data.message === 'Job completed successfully') return t('ingest.status.completed');
      break;
    default:
      return;
  }
  return typeof event.data.message === 'string' ? event.data.message : undefined;
}

function firstKey(subjectId: string, jobId: string) {
  return 'weftwise:ingest:first:' + subjectId + ':' + jobId;
}
export function firstRead(subjectId: string, jobId: string) {
  try {
    return sessionStorage.getItem(firstKey(subjectId, jobId));
  } catch {
    return null;
  }
}
export function rememberFirstRead(subjectId: string, jobId: string, slug: string | null) {
  try {
    const key = firstKey(subjectId, jobId);
    if (slug) sessionStorage.setItem(key, slug);
    else sessionStorage.removeItem(key);
  } catch {
    /* 隐私模式下选择仅保留在组件内。 */
  }
}
