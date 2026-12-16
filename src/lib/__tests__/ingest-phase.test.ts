import { expect, it } from 'vitest';
import type { JobStreamEvent } from '@/hooks/use-job-stream';
import { currentIngestPhase } from '../ingest-phase';

it('排队和仅连接 SSE 时没有解析阶段，分节写作和后续阶段按实际事件更新', () => {
  const events = [{ type: 'job:queued', data: {} }] as JobStreamEvent[];
  expect(currentIngestPhase([])).toBe(-1);
  expect(currentIngestPhase(events)).toBe(-1);
  const write = { type: 'agent:run-started', data: { data: { skillId: 'ingest-writer-section' } } } as JobStreamEvent;
  expect(currentIngestPhase([write])).toBe(2);
  expect(currentIngestPhase([{ ...write, type: 'ingest:verify' }, write])).toBe(4);
});
