import type { JobStreamEvent } from './contracts';
import { SYNTHETIC_FINAL_ID } from '@/hooks/job-stream-logic';

/** -1 表示尚无阶段证据。SSE 连接、入队和断点恢复本身都不是解析。 */
export function phaseIndexForEvent(event: JobStreamEvent): number | null {
  if (event.id === SYNTHETIC_FINAL_ID) return null;
  const { type } = event;
  const skillId = (event.data?.data as { skillId?: unknown } | undefined)?.skillId;
  const skill = typeof skillId === 'string' ? skillId : '';
  if (type === 'ingest:committing' || type === 'job:completed') return 5;
  if (type === 'ingest:verify' || skill.startsWith('ingest-verifier')) return 4;
  if (skill === 'ingest-enricher') return 3;
  if (type === 'ingest:outline' || type === 'ingest:section' || skill.startsWith('ingest-writer')) return 2;
  if (type === 'ingest:planning' || skill === 'ingest-planner') return 1;
  if (type === 'ingest:parsing' || type === 'ingest:chunking' || skill === 'ingest-chunk-summarizer') return 0;
  return null;
}

export function currentIngestPhase(events: JobStreamEvent[]): number {
  return events.reduce((max, event) => event.type === 'job:retrying'
    ? -1 : Math.max(max, phaseIndexForEvent(event) ?? -1), -1);
}

export function ingestTaskHref(id: string) {
  return '/ingest?task=' + encodeURIComponent(id);
}
