import type { JobStreamEvent } from './contracts';
import { SYNTHETIC_FINAL_ID } from '@/hooks/job-stream-logic';

/** -1 表示尚无阶段证据。SSE 连接、入队和断点恢复本身都不是解析。 */
export function phaseIndexForEvent(event: JobStreamEvent): number | null {
  if (event.id === SYNTHETIC_FINAL_ID) return null;
  const { type } = event;
  const skillId = (event.data?.data as { skillId?: unknown } | undefined)?.skillId;
  const skill = typeof skillId === 'string' ? skillId : '';
  if (type === 'ingest:waiting-page') return 2;
  if (type === 'ingest:working' || type === 'ingest:saved' || type === 'ingest:reused') {
    const stage = (event.data?.data as { stage?: string } | undefined)?.stage;
    if (stage === 'writer-page') return 2;
    if (stage === 'enricher-page' || stage === 'figure-page') return 3;
    if (stage === 'verifier-page') return 4;
  }
  if (type === 'ingest:summarized' || (type === 'ingest:planning' &&
      (event.data?.data as { path?: unknown } | undefined)?.path === 'map-reduce')) return 0;
  if (type === 'ingest:planned') return 1;
  if (type === 'ingest:figure') return 3;
  if (type === 'ingest:saving' || type === 'ingest:committing' || type === 'job:completed') return 5;
  if (type === 'ingest:verify' || skill.startsWith('ingest-verifier')) return 4;
  if (skill === 'ingest-enricher') return 3;
  if (type === 'ingest:outline' || type === 'ingest:section' || skill.startsWith('ingest-writer')) return 2;
  if (type === 'ingest:planning' || skill === 'ingest-planner') return 1;
  if (type === 'ingest:parsing' || type === 'ingest:chunking' || skill === 'ingest-chunk-summarizer') return 0;
  return null;
}

export function currentIngestPhase(events: JobStreamEvent[]): number {
  let furthest = -1;
  const active = new Map<string, number>();
  for (const event of events) {
    // 租约过期由另一个 worker 重领时，只有新一轮 start，没有 retrying。
    if (event.type === 'job:retrying' || event.type === 'ingest:start') {
      active.clear();
      furthest = -1;
      continue;
    }
    const phase = phaseIndexForEvent(event);
    if (phase === null) continue;
    furthest = Math.max(furthest, phase);
    const data = event.data?.data as { slug?: unknown; stage?: unknown } | undefined;
    if (typeof data?.slug !== 'string' || data.stage === 'figure-page') continue;
    if (event.type === 'ingest:working' || event.type === 'ingest:waiting-page') active.set(data.slug, phase);
    if ((event.type === 'ingest:saved' || event.type === 'ingest:reused') && active.get(data.slug) === phase) {
      active.delete(data.slug);
    }
  }
  // 同时有多页在不同阶段时，进度条只能勾掉最早在途阶段之前的步骤。收尾已等待全部页面。
  return furthest === 5 ? furthest : Math.min(furthest, ...active.values());
}

export function ingestTaskHref(id: string) {
  return '/ingest?task=' + encodeURIComponent(id);
}
