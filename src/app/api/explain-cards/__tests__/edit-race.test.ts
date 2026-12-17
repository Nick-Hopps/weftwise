import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'explain-edit-'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'test.db'));
  vi.stubEnv('WIKI_API_KEY', '');
  vi.resetModules();
});
afterEach(async () => {
  const { getRawDb } = await import('@/server/db/client');
  if (getRawDb().open) getRawDb().close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const subjects = await import('@/server/db/repos/subjects-repo');
  const cards = await import('@/server/db/repos/explain-cards-repo');
  const { PATCH } = await import('../[id]/route');
  const subjectId = subjects.create({ slug: 'card-edit', name: 'Card' }).id;
  const anchor = { start: 0, end: 1, markdown: '段', prefix: '', suffix: '', quote: '段', section: null };
  const { id } = cards.createCard({ subjectId, pageSlug: 'p', quote: '段', section: null, anchor });
  cards.setStatus(id, 'failed');
  const patch = (body: object) =>
    PATCH(
      new NextRequest('http://localhost/api/explain-cards/' + id, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id }) },
    );
  const retry = () => cards.retryFailedCard(id, subjectId, 'p');
  return { id, cards, patch, retry };
}

const draft = { contentMd: '手写的解释', base: { pageSlug: 'p', status: 'failed', contentMd: '' } };

it('重试先拿到原卡时，人工保存不能返回假成功，组合请求也不折叠该卡', async () => {
  const { id, cards, patch, retry } = await setup();
  expect(retry()?.status).toBe('generating');
  const res = await patch({ ...draft, collapsed: true });
  expect(res.status).toBe(409);
  expect(cards.getCard(id)).toMatchObject({ status: 'generating', contentMd: '', collapsed: false });
  expect((await patch({ contentMd: '旧客户端' })).status).toBe(409);
  cards.setStatus(id, 'failed');
  expect((await patch(draft)).status).toBe(200);
  expect(cards.getCard(id)).toMatchObject({ status: 'ready', contentMd: draft.contentMd });
});

it('延迟到重试完成才送达的编辑不能覆盖新的解释', async () => {
  const { id, cards, patch, retry } = await setup();
  retry();
  cards.updateContent(id, '新生成的解释', 'ready');
  expect((await patch(draft)).status).toBe(409);
  expect(cards.getCard(id)?.contentMd).toBe('新生成的解释');
});

it('人工保存先完成时重试失效，单独折叠不影响编辑基准，旧正文不能覆盖新正文', async () => {
  const { id, cards, patch, retry } = await setup();
  expect((await patch({ collapsed: true })).status).toBe(200);
  expect((await patch(draft)).status).toBe(200);
  expect(retry()).toBeNull();
  expect(cards.getCard(id)).toMatchObject({ contentMd: draft.contentMd, status: 'ready', collapsed: true });
  const base = { pageSlug: 'p', status: 'ready', contentMd: draft.contentMd };
  expect((await patch({ base, contentMd: '改过' })).status).toBe(200);
  expect((await patch({ base, contentMd: '迟到的修改' })).status).toBe(409);
  expect(cards.getCard(id)?.contentMd).toBe('改过');
  cards.deleteCard(id);
  expect((await patch(draft)).status).toBe(404);
});

it('失联的生成只允许显式释放同一轮，重试后迟到的成功和失败都无效', async () => {
  const { id, cards, patch, retry } = await setup();
  const first = retry()!;
  expect(first.status).toBe('generating');
  const release = () => patch({ releaseGeneration: first.updatedAt });
  try {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(first.updatedAt) + 599_999);
    expect((await release()).status).toBe(409);
    vi.setSystemTime(Date.parse(first.updatedAt) + 600_001);
    expect(cards.getCard(id)).toMatchObject({ status: 'generating', recoverable: true });
    expect((await release()).status).toBe(200);
    expect(cards.getCard(id)?.status).toBe('failed');
    const next = retry()!;
    expect(next.status).toBe('generating');
    expect((await release()).status).toBe(409);
    expect(cards.settleGeneration(id, first.updatedAt, '旧结果')).toBeNull();
    expect(cards.settleGeneration(id, first.updatedAt)).toBeNull();
    cards.movePage(next.subjectId, 'p', 'moved');
    expect(cards.settleGeneration(id, next.updatedAt, '新结果')).toMatchObject({
      pageSlug: 'moved',
      status: 'ready',
      contentMd: '新结果',
    });
    expect(cards.settleGeneration(id, next.updatedAt)).toBeNull();
    expect(cards.getCard(id)?.status).toBe('ready');
  } finally {
    vi.useRealTimers();
  }
});

it('旧标签页不带基准的保存不能覆盖重试结果或其他窗口已保存的手稿', async () => {
  const { id, cards, patch, retry } = await setup();
  const stale = () => patch({ contentMd: '没有基准的稿件' });
  retry();
  cards.updateContent(id, '模型结果', 'ready');
  expect((await stale()).status).toBe(409);
  expect(
    (
      await patch({
        base: { pageSlug: 'p', status: 'ready', contentMd: '模型结果' },
        contentMd: '已保存的手稿',
      })
    ).status,
  ).toBe(200);
  expect((await stale()).status).toBe(409);
  expect(cards.getCard(id)?.contentMd).toBe('已保存的手稿');
  expect((await patch({ collapsed: true })).status).toBe(200);
});

it('另一个窗口移动文章后，即使原卡内容没有改变也不能按原页保存', async () => {
  const { cards, id, patch } = await setup();
  const original = cards.getCard(id)!;
  cards.movePage(original.subjectId, original.pageSlug, 'new-page');
  const res = await patch({ ...draft, base: { ...draft.base, pageSlug: original.pageSlug } });
  expect(res.status).toBe(409);
  expect(cards.getCard(id)).toMatchObject({ pageSlug: 'new-page', contentMd: '', status: 'failed' });
});
