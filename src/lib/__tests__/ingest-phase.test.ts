import { expect, it } from 'vitest';
import type { JobStreamEvent } from '@/hooks/use-job-stream';
import { currentIngestPhase } from '../ingest-phase';

it('排队和仅连接 SSE 时没有解析阶段，分节写作和后续阶段按实际事件更新', () => {
  const events = [{ type: 'job:queued', data: {} }] as JobStreamEvent[];
  expect(currentIngestPhase([])).toBe(-1);
  expect(currentIngestPhase(events)).toBe(-1);
  const write = {
    type: 'agent:run-started',
    data: { data: { skillId: 'ingest-writer-section' } },
  } as JobStreamEvent;
  expect(currentIngestPhase([write])).toBe(2);
  expect(currentIngestPhase([{ ...write, type: 'ingest:verify' }, write])).toBe(4);
});

it('持久化大纲与分节事件本身就是写作证据', () => {
  for (const type of ['ingest:outline', 'ingest:section'])
    expect(currentIngestPhase([{ type, data: {} }])).toBe(2);
});

it('非文本 skillId 不构成采集阶段，未知类型仍可展示', () => {
  const data = { data: { skillId: 42 }, message: 'Custom' };
  expect(currentIngestPhase([{ type: 'custom:next', data }])).toBe(-1);
  expect(currentIngestPhase([{ type: 'ingest:section', data }])).toBe(2);
});

it('仅有合成终态不推断写入提交，保留已经明确的阶段', () => {
  const final = { id: 'final', type: 'job:completed', data: {} };
  expect(currentIngestPhase([final])).toBe(-1);
  expect(currentIngestPhase([{ type: 'ingest:verify', data: {} }, final])).toBe(4);
  expect(currentIngestPhase([{ ...final, id: 'real' }, final])).toBe(5);
});
