import { expect, it } from 'vitest';
import { ReadingVisit } from '../reading-visit';
import type { ReadingDetail, ReadingLocation } from '@/lib/contracts';

const bodyVersion = 'a'.repeat(64);
const place = (ratio: number): ReadingLocation => ({ ratio, headingId: null, block: null });
const initial = { bodyVersion, record: null };
function detail(revision: string, furthest = 51): ReadingDetail {
  return {
    bodyVersion,
    record: {
      slug: 'a',
      revision,
      location: place(0.42),
      locationVersion: bodyVersion,
      furthest,
      hasUpdate: false,
      updatedAt: '2026-12-16T12:00:00Z',
    },
  };
}

function start() {
  const v = new ReadingVisit('a', bodyVersion);
  v.visible(true, 0);
  v.receive(initial);
  return v;
}

it('不足 2.5 秒或只自动定位不覆盖旧位置，隐藏时暂停；来回翻保留峰值', () => {
  const v = start();
  v.observe(place(0.6), { scrollable: true, progress: 72 }, false);
  expect(v.take(4000)).toBeNull();
  const brief = start();
  brief.observe(place(0.6), { scrollable: true, progress: 72 }, true);
  brief.visible(false, 1000);
  expect(brief.take(60_000)).toBeNull();
  brief.visible(true, 60_000);
  brief.observe(place(0.2), { scrollable: true, progress: 23 }, true);
  expect(brief.take(61499)).toBeNull();
  expect(brief.take(61500)).toEqual({
    action: 'save',
    bodyVersion,
    slug: 'a',
    revision: null,
    location: place(0.2),
    peak: 72,
    visibleMs: 2500,
  });
});

it('只在当前仍为短文时无滚动读完，不将短暂的空白布局当读到底', () => {
  const v = start();
  v.observe(place(0), { scrollable: false, progress: 100 }, false);
  expect(v.take(29999)).toBeNull();
  v.observe(place(0), { scrollable: true, progress: 0 }, false);
  expect(v.take(30000)).toBeNull();
  v.observe(place(0), { scrollable: false, progress: 100 }, false);
  expect(v.take(30001)).toMatchObject({ peak: 100 });
  v.saved(detail('done', 100));
  expect(v.take(60000)).toBeNull();
});

it('读到底后回看也能在 30 秒确认；请求串行，保留请求期间最新移动，不重复提交', () => {
  const v = start();
  v.observe(place(0.9), { scrollable: true, progress: 98 }, true);
  expect(v.take(3000)).toMatchObject({ peak: 98, revision: null });
  v.observe(place(0.2), { scrollable: true, progress: 23 }, true);
  expect(v.take(30000)).toBeNull();
  v.saved(detail('first', 98));
  expect(v.take(30001)).toMatchObject({ location: place(0.2), peak: 98, revision: 'first', visibleMs: 30001 });
  v.saved(detail('done', 100));
  expect(v.take(40000)).toBeNull();
});

it('冲突或远端变化时不重放旧记录，新的主动滚动才继续；正文过期禁止保存', () => {
  const v = start();
  v.observe(place(0.9), { scrollable: true, progress: 99 }, true);
  expect(v.take(3500)).not.toBeNull();
  v.conflicted(detail('remote'));
  expect(v.take(32000)).toBeNull();
  v.observe(place(0.3), { scrollable: true, progress: 35 }, true);
  expect(v.take(32000)).toMatchObject({ revision: 'remote', peak: 35 });
  v.saved(detail('new'));
  v.observe(place(0.5), { scrollable: true, progress: 61 }, true);
  v.receive(detail('elsewhere'));
  expect(v.take(36000)).toBeNull();
  v.receive({ ...initial, bodyVersion: 'b'.repeat(64) });
  v.observe(place(0.2), { scrollable: true, progress: 23 }, true);
  expect(v.take(39000)).toBeNull();
});

it('网络失败后只由重试或下一次移动触发；没有真实版本不提交', () => {
  const v = new ReadingVisit('a', bodyVersion);
  v.visible(true, 0);
  v.observe(place(0.2), { scrollable: true, progress: 23 }, true);
  expect(v.take(3000)).toBeNull();
  v.receive(initial);
  const write = v.take(3001);
  expect(write).not.toBeNull();
  v.failed();
  expect(v.take(3002)).toBeNull();
  v.retry();
  expect(v.take(3003)).toMatchObject({ peak: 23 });
});

it('已读新版本必须重新满足停留到底，或显式确认，不能因上次读完误清除', () => {
  const v = new ReadingVisit('a', bodyVersion);
  v.visible(true, 0);
  const updated = detail('old', 100);
  updated.record!.hasUpdate = true;
  v.receive(updated);
  v.observe(place(0.3), { scrollable: true, progress: 35 }, true);
  expect(v.take(31000)).toMatchObject({ peak: 35 });
  v.saved(updated);
  expect(v.confirm()).toEqual({ action: 'acknowledge', slug: 'a', revision: 'old', bodyVersion });
  expect(v.confirm()).toBeNull();
  v.saved(detail('seen', 100));
  expect(v.confirm()).toBeNull();
});
