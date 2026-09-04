import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PersistedMarkdownBlockAnchor } from '@/lib/contracts';

let dir: string;
let prev: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'explain-cards-repo-'));
  prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = prev;
  rmSync(dir, { recursive: true, force: true });
});

const anchor: PersistedMarkdownBlockAnchor = {
  start: 10,
  end: 42,
  markdown: '目标段落原文。',
  prefix: '前文',
  suffix: '后文',
  quote: '目标段落',
  section: '章节一',
};

async function setup() {
  const subjectsRepo = await import('../subjects-repo');
  const cardsRepo = await import('../explain-cards-repo');
  const subjectId = subjectsRepo.create({ slug: 'card-subj', name: 'S' }).id;
  return { cardsRepo, subjectsRepo, subjectId };
}

describe('explain-cards-repo', () => {
  it('create 后可按页读回，初始 status=generating、collapsed=false', async () => {
    const { cardsRepo, subjectId } = await setup();
    const card = cardsRepo.createCard({ subjectId, pageSlug: 'p1', anchor, quote: '目标段落', section: '章节一' });
    expect(card.status).toBe('generating');

    const rows = cardsRepo.listForPage(subjectId, 'p1');
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(card.id);
    expect(rows[0].anchor).toEqual(anchor);
    expect(rows[0].collapsed).toBe(false);
    expect(rows[0].contentMd).toBe('');
  });

  it('updateContent 落正文并置 ready；setStatus/setCollapsed 生效', async () => {
    const { cardsRepo, subjectId } = await setup();
    const card = cardsRepo.createCard({ subjectId, pageSlug: 'p1', anchor, quote: 'q', section: null });

    cardsRepo.updateContent(card.id, '深挖内容。', 'ready');
    cardsRepo.setCollapsed(card.id, true);
    const row = cardsRepo.getCard(card.id)!;
    expect(row.contentMd).toBe('深挖内容。');
    expect(row.status).toBe('ready');
    expect(row.collapsed).toBe(true);

    cardsRepo.setStatus(card.id, 'failed');
    expect(cardsRepo.getCard(card.id)!.status).toBe('failed');
  });

  it('appendImage 落 asset 并可读回；deleteCard 级联删 asset', async () => {
    const { cardsRepo, subjectId } = await setup();
    const card = cardsRepo.createCard({ subjectId, pageSlug: 'p1', anchor, quote: 'q', section: null });

    const assetId = cardsRepo.appendImage(card.id, { mediaType: 'image/png', dataBase64: 'aGVsbG8=' });
    const asset = cardsRepo.getAsset(assetId)!;
    expect(asset.mediaType).toBe('image/png');
    expect(asset.dataBase64).toBe('aGVsbG8=');

    cardsRepo.deleteCard(card.id);
    expect(cardsRepo.getCard(card.id)).toBeNull();
    expect(cardsRepo.getAsset(assetId)).toBeNull();
  });

  it('deleteByPage 清空该页卡片与 asset；不影响他页', async () => {
    const { cardsRepo, subjectId } = await setup();
    const c1 = cardsRepo.createCard({ subjectId, pageSlug: 'p1', anchor, quote: 'q', section: null });
    cardsRepo.appendImage(c1.id, { mediaType: 'image/png', dataBase64: 'YQ==' });
    cardsRepo.createCard({ subjectId, pageSlug: 'p2', anchor, quote: 'q', section: null });

    cardsRepo.deleteByPage(subjectId, 'p1');
    expect(cardsRepo.listForPage(subjectId, 'p1')).toEqual([]);
    expect(cardsRepo.listForPage(subjectId, 'p2')).toHaveLength(1);
  });

  it('movePage 迁移卡片页面绑定', async () => {
    const { cardsRepo, subjectId } = await setup();
    cardsRepo.createCard({ subjectId, pageSlug: 'old', anchor, quote: 'q', section: null });
    cardsRepo.movePage(subjectId, 'old', 'new');
    expect(cardsRepo.listForPage(subjectId, 'old')).toEqual([]);
    expect(cardsRepo.listForPage(subjectId, 'new')).toHaveLength(1);
  });

  it('删除 subject 级联清卡片与 asset', async () => {
    const { cardsRepo, subjectsRepo, subjectId } = await setup();
    const card = cardsRepo.createCard({ subjectId, pageSlug: 'p1', anchor, quote: 'q', section: null });
    const assetId = cardsRepo.appendImage(card.id, { mediaType: 'image/png', dataBase64: 'YQ==' });
    subjectsRepo.deleteWithContents(subjectId);
    expect(cardsRepo.getCard(card.id)).toBeNull();
    expect(cardsRepo.getAsset(assetId)).toBeNull();
  });
});

describe('EvidenceKind: deep-explain-request', () => {
  it('注册为 strong negative（与 selection-ask 同权）', async () => {
    const { EVIDENCE_KIND_META, isEvidenceKind } = await import('@/lib/contracts');
    expect(isEvidenceKind('deep-explain-request')).toBe(true);
    expect(EVIDENCE_KIND_META['deep-explain-request']).toEqual({ polarity: 'negative', strength: 'strong' });
  });
});
