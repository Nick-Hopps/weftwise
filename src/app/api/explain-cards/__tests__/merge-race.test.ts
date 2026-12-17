import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const update = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/page-write', () => ({ updatePageInSubject: update }));
vi.mock('@/server/wiki/wiki-store', () => ({
  readPageInSubject: () => ({ body: '目标段落。\n\n其他正文。' }),
}));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'explain-merge-'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'test.db'));
  vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
  vi.stubEnv('WIKI_API_KEY', '');
  update.mockReset().mockResolvedValue({ updatedSlug: 'p', referencesUpdated: 0 });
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
  const { POST } = await import('../[id]/merge/route');
  const { PATCH } = await import('../[id]/route');
  const subjectId = subjects.create({ slug: 'notes', name: 'Card' }).id;
  const anchor = {
    start: 0,
    end: 5,
    markdown: '目标段落。',
    prefix: '',
    suffix: '',
    quote: '目标段落',
    section: null,
  };
  const { id } = cards.createCard({ subjectId, pageSlug: 'p', quote: '目标段落', section: null, anchor });
  const image = cards.appendImage(id, { mediaType: 'image/png', dataBase64: 'aGVsbG8=' });
  const base = { pageSlug: 'p', contentMd: '初稿。\n\n![图](/api/card-assets/' + image + ')', status: 'ready' };
  cards.updateContent(id, base.contentMd, 'ready');
  const url = 'http://localhost/api/explain-cards/' + id;
  const params = Promise.resolve({ id });
  const merge = (payload: object = { base }) =>
    POST(new NextRequest(url + '/merge', { method: 'POST', body: JSON.stringify({ subjectId, ...payload }) }), {
      params,
    });
  const patch = (payload: object) =>
    PATCH(new NextRequest(url, { method: 'PATCH', body: JSON.stringify(payload) }), { params });
  return { merge, patch, base, cards, id, image, subjectId };
}

it('写入期间另一窗口已成功保存新版，旧版并入后必须保留新卡与它的图片', async () => {
  const { merge, patch, base, cards, id, image } = await setup();
  const contentMd = base.contentMd + '\n新的解释';
  let saved = 0;
  update.mockImplementationOnce(async () => {
    saved = (await patch({ contentMd, base })).status;
  });
  const response = await merge();
  expect(response.status).toBe(200);
  expect(saved).toBe(200);
  expect(update.mock.calls[0][1].body).toContain('初稿。');
  expect(update.mock.calls[0][1].body).not.toContain('新的解释');
  expect(cards.getCard(id)?.contentMd).toBe(contentMd);
  expect(cards.getAsset(image)?.cardId).toBe(id);
  expect(await response.json()).toMatchObject({ merged: true, cardRetained: true });
});

it('并入开始前内容已变，旧的确认不能写入未读新内容', async () => {
  const { merge, patch, base, cards, id } = await setup();
  expect((await patch({ contentMd: '后来补充', base })).status).toBe(200);
  const response = await merge();
  expect(response.status).toBe(409);
  expect(update).not.toHaveBeenCalled();
  expect(cards.getCard(id)?.contentMd).toBe('后来补充');
});

it('并入期间移动到其他页的卡片不能按原页删除', async () => {
  const { merge, cards, id, subjectId, image } = await setup();
  update.mockImplementationOnce(async () => cards.movePage(subjectId, 'p', 'new-page'));
  const response = await merge();
  expect(cards.getCard(id)?.pageSlug).toBe('new-page');
  expect(cards.getAsset(image)).toBeTruthy();
  expect(await response.json()).toMatchObject({ merged: true, cardRetained: true });
});

it('仅改变折叠态仍可删除原卡和图片，已删除的卡不会因为并入响应再次出现', async () => {
  const { merge, patch, cards, id, image } = await setup();
  update.mockImplementationOnce(async () => {
    await patch({ collapsed: true });
  });
  const response = await merge();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ merged: true, cardRetained: false });
  expect(cards.getCard(id)).toBeNull();
  expect(cards.getAsset(image)).toBeNull();
});

it('旧窗口未提供所见内容时先要求刷新，不提交未确认的新版本', async () => {
  const { merge, cards, id } = await setup();
  expect((await merge({})).status).toBe(409);
  expect(update).not.toHaveBeenCalled();
  expect(cards.getCard(id)).toBeTruthy();
});

it('正文已经写入后若清理卡片失败，不能返回让读者重做同一次写入的错误', async () => {
  const { merge, cards, id, image } = await setup();
  const db = (await import('@/server/db/client')).getRawDb();
  db.exec(
    "CREATE TRIGGER block_cleanup BEFORE DELETE ON explain_cards BEGIN SELECT RAISE(ABORT,'cleanup failed'); END;",
  );
  const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const response = await merge();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ merged: true, cardRetained: true });
    expect(update).toHaveBeenCalledOnce();
    expect(cards.getCard(id)).toBeTruthy();
    expect(cards.getAsset(image)).toBeTruthy();
  } finally {
    warn.mockRestore();
  }
});
