import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PersistedTextRangeAnchor } from '@/lib/contracts';

let dir: string;
let prev: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'highlights-repo-'));
  prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = prev;
  rmSync(dir, { recursive: true, force: true });
});

const anchor: PersistedTextRangeAnchor = {
  start: 10,
  end: 42,
  markdown: '目标段落原文，其中含有重复词与重复词。',
  prefix: '前文',
  suffix: '后文',
  quote: '重复词',
  section: '章节一',
  occurrence: 1,
};

async function setup() {
  const subjectsRepo = await import('../subjects-repo');
  const repo = await import('../highlights-repo');
  const subjectId = subjectsRepo.create({ slug: 'hl-subj', name: 'S' }).id;
  return { repo, subjectsRepo, subjectId };
}

describe('highlights-repo', () => {
  it('create 后可按页读回，anchor 含 occurrence 往返一致', async () => {
    const { repo, subjectId } = await setup();
    const created = repo.create({ subjectId, pageSlug: 'p1', anchor, color: 'orange' });
    expect(created.color).toBe('orange');

    const rows = repo.listForPage(subjectId, 'p1');
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(created.id);
    expect(rows[0].anchor).toEqual(anchor);
    expect(rows[0].pageSlug).toBe('p1');
  });

  it('listForPage 按 createdAt 升序，且只返回本页本 subject 的行', async () => {
    const { repo, subjectsRepo, subjectId } = await setup();
    const other = subjectsRepo.create({ slug: 'hl-other', name: 'O' }).id;
    const a = repo.create({ subjectId, pageSlug: 'p1', anchor, color: 'orange' });
    const b = repo.create({ subjectId, pageSlug: 'p1', anchor: { ...anchor, quote: 'x', occurrence: 0 }, color: 'green' });
    repo.create({ subjectId, pageSlug: 'p2', anchor, color: 'blue' });
    repo.create({ subjectId: other, pageSlug: 'p1', anchor, color: 'yellow' });

    const rows = repo.listForPage(subjectId, 'p1');
    expect(rows.map((r) => r.id)).toEqual([a.id, b.id]);
  });

  it('setColor 改色并推进 updatedAt', async () => {
    const { repo, subjectId } = await setup();
    const created = repo.create({ subjectId, pageSlug: 'p1', anchor, color: 'orange' });

    repo.setColor(created.id, 'blue');
    const row = repo.get(created.id)!;
    expect(row.color).toBe('blue');
    expect(row.updatedAt >= created.updatedAt).toBe(true);
  });

  it('remove 删除单条且幂等', async () => {
    const { repo, subjectId } = await setup();
    const created = repo.create({ subjectId, pageSlug: 'p1', anchor, color: 'orange' });

    repo.remove(created.id);
    expect(repo.get(created.id)).toBeNull();
    expect(() => repo.remove(created.id)).not.toThrow();
  });

  it('deleteByPage 只清该页', async () => {
    const { repo, subjectId } = await setup();
    repo.create({ subjectId, pageSlug: 'p1', anchor, color: 'orange' });
    repo.create({ subjectId, pageSlug: 'p2', anchor, color: 'green' });

    repo.deleteByPage(subjectId, 'p1');
    expect(repo.listForPage(subjectId, 'p1')).toHaveLength(0);
    expect(repo.listForPage(subjectId, 'p2')).toHaveLength(1);
  });

  it('movePage 迁移 page_slug，不影响其它 subject 同名页', async () => {
    const { repo, subjectsRepo, subjectId } = await setup();
    const other = subjectsRepo.create({ slug: 'hl-other2', name: 'O' }).id;
    repo.create({ subjectId, pageSlug: 'old', anchor, color: 'orange' });
    repo.create({ subjectId: other, pageSlug: 'old', anchor, color: 'blue' });

    repo.movePage(subjectId, 'old', 'new');
    expect(repo.listForPage(subjectId, 'old')).toHaveLength(0);
    expect(repo.listForPage(subjectId, 'new')).toHaveLength(1);
    expect(repo.listForPage(other, 'old')).toHaveLength(1);
  });

  it('删除 subject 级联清空其高亮（FK CASCADE）', async () => {
    const { repo, subjectsRepo, subjectId } = await setup();
    repo.create({ subjectId, pageSlug: 'p1', anchor, color: 'orange' });

    subjectsRepo.deleteWithContents(subjectId);
    expect(repo.listForPage(subjectId, 'p1')).toHaveLength(0);
  });
});

it('同一页面的新旧高亮可同时读回，重上色不丢链接位置', async () => {
  const { repo, subjectId } = await setup();
  const old = repo.create({ subjectId, pageSlug: 'p1', anchor, color: 'orange' });
  const current = { ...anchor, linkPoint: { offset: 3, inset: 1 } };
  const next = repo.create({ subjectId, pageSlug: 'p1', anchor: current, color: 'green' });
  repo.setColor(next.id, 'yellow');
  expect(repo.listForPage(subjectId, 'p1')).toHaveLength(2);
  expect(repo.get(old.id)?.anchor).toEqual(anchor);
  expect(repo.get(next.id)?.anchor).toEqual(current);
});


it('保存并重新读取自动标题高亮的选区末尾', async () => {
  const { repo, subjectId } = await setup();
  const value = { ...anchor, linkPoint: { offset: 3, inset: 1, last: { offset: 3, inset: 3 } } };
  const item = repo.create({ subjectId, pageSlug: 'p1', anchor: value, color: 'orange' });
  expect(repo.get(item.id)?.anchor).toEqual(value);
});
