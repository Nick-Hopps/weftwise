import { expect, it } from 'vitest';
import type { JobStreamEvent } from '@/hooks/use-job-stream';
import { currentIngestPhase } from '../ingest-phase';

it('跨页并行时以最早仍在处理的阶段为准，配图保存不代表增强完成', () => {
  const page = (type: string, slug: string, stage: string) => ({ type, data: { data: { slug, stage } } });
  const events: JobStreamEvent[] = [
    page('ingest:working', 'slow', 'writer-page'),
    page('ingest:working', 'fast', 'enricher-page'),
    page('ingest:saved', 'fast', 'figure-page'),
    page('ingest:reused', 'cached', 'verifier-page'),
  ];
  expect(currentIngestPhase(events)).toBe(2);
  events.push(page('ingest:saved', 'slow', 'writer-page'));
  expect(currentIngestPhase(events)).toBe(3);
  expect(currentIngestPhase([...events, { type: 'ingest:saving', data: {} }])).toBe(5);
  expect(currentIngestPhase([...events, { type: 'job:retrying', data: {} }])).toBe(-1);
  expect(currentIngestPhase([...events, { type: 'ingest:start', data: {} }])).toBe(-1);
  events.push(page('ingest:saved', 'fast', 'enricher-page'));
  expect(currentIngestPhase(events)).toBe(4);
});

it('同页排队时其他页先完成核查也不能把写作标成已完成', () => {
  const data = { data: { slug: 'shared', stage: 'writer-page' } };
  const events = [{ type: 'ingest:waiting-page', data }, { type: 'ingest:verify', data: {} }];
  expect(currentIngestPhase(events)).toBe(2);
  expect(currentIngestPhase([...events, { type: 'ingest:reused', data }])).toBe(4);
});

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

it('区分等待保存和已经提交，识别图片及逐页进度阶段', () => {
  for (const [type, stage, expected] of [
    ['ingest:planned', '', 1],
    ['ingest:working', 'writer-page', 2],
    ['ingest:saved', 'enricher-page', 3],
    ['ingest:figure', '', 3],
    ['ingest:saved', 'verifier-page', 4],
    ['ingest:saving', '', 5],
  ] as const)
    expect(currentIngestPhase([{ type, data: { data: { stage } } }])).toBe(expected);
});
it('长文规划信号先于分块摘要，模型实际启动再推进到规划', () => {
  const events = [
    { type: 'ingest:planning', data: { data: { path: 'map-reduce' } } },
    { type: 'ingest:summarized', data: { data: { saved: 2, total: 4 } } },
  ];
  expect(currentIngestPhase(events)).toBe(0);
  expect(currentIngestPhase([...events, { type: 'ingest:planned', data: {} }])).toBe(1);
});

it('租约重领没有 retrying 事件时，下一次开始仍应重置上轮阶段', () => {
  const events = [
    { type: 'ingest:verify', data: {} },
    { type: 'ingest:start', data: {} },
    { type: 'ingest:parsing', data: {} },
  ];
  expect(currentIngestPhase(events)).toBe(0);
});

it('重领后的时间线没有本轮证据时隐藏旧解析和残留小节，保留本轮开始与排队',async()=>{
 const {attemptEvents}=await import('../ingest-studio');
 const start={type:'ingest:start',data:{}};
 const parsing={type:'ingest:parsing',data:{}};
 const failed={type:'job:failed',data:{}};
 const section={type:'ingest:section',data:{}};
 expect(attemptEvents([start,parsing,failed],2)).toEqual([]);
 expect(attemptEvents([section,failed],2)).toEqual([]);
 const actual={type:'ingest:start',data:{data:{attempt:2}}};
 expect(attemptEvents([section,actual,parsing],2)).toEqual([actual,parsing]);
 const retry={type:'job:retrying',data:{data:{manual:true}}};
 expect(attemptEvents([section,retry],2)).toEqual([retry]);
});
