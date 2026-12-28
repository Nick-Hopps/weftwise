import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Subject } from '@/lib/contracts';

const PAGE_BODY = ['# 章节一', '', '切线空间由 TBN 基定义，这段是锚点段落。', '', '其他段落。'].join('\n');

vi.mock('../../db/repos/pages-repo', () => ({
  getPageBySlug: vi.fn((_subjectId: string, slug: string) => (slug === 'missing' ? null : { slug, title: 'T', summary: 'S' })),
  isMetaPage: vi.fn((p: { slug: string }) => p.slug === 'index'),
}));

vi.mock('../../wiki/wiki-store', () => ({
  readPageInSubject: vi.fn(() => ({ body: PAGE_BODY, frontmatter: { title: 'T' } })),
}));

const mockCreate = vi.hoisted(() => vi.fn());
const mockListForPage = vi.hoisted(() => vi.fn((..._a: unknown[]) => []));
vi.mock('../../db/repos/highlights-repo', () => ({
  create: (...a: unknown[]) => mockCreate(...a),
  listForPage: (...a: unknown[]) => mockListForPage(...a),
}));

import { createHighlight } from '../highlight-service';

const subject = { id: 's1', slug: 'general', name: 'G' } as Subject;
const paraStart = PAGE_BODY.indexOf('切线空间');
const paraEnd = PAGE_BODY.indexOf('。', paraStart) + 1;

function input(over: Partial<Parameters<typeof createHighlight>[2]> = {}) {
  return {
    quote: 'TBN 基',
    section: '章节一',
    blockStart: paraStart,
    blockEnd: paraEnd,
    occurrence: 0,
    color: 'orange' as const,
    ...over,
  };
}

beforeEach(() => {
  mockCreate.mockReset().mockImplementation((row: object) => ({ id: 'hl-1', ...row }));
});

describe('createHighlight', () => {
  it('单块选区落库，anchor 带 occurrence 与块原文', () => {
    createHighlight(subject, 'tangent-space', input({ occurrence: 2 }));

    expect(mockCreate).toHaveBeenCalledTimes(1);
    const arg = mockCreate.mock.calls[0][0] as {
      subjectId: string; pageSlug: string; color: string;
      anchor: { occurrence: number; markdown: string; quote: string; section: string | null };
    };
    expect(arg.subjectId).toBe('s1');
    expect(arg.pageSlug).toBe('tangent-space');
    expect(arg.color).toBe('orange');
    expect(arg.anchor.occurrence).toBe(2);
    expect(arg.anchor.markdown).toBe('切线空间由 TBN 基定义，这段是锚点段落。');
    expect(arg.anchor.quote).toBe('TBN 基');
    expect(arg.anchor.section).toBe('章节一');
  });

  it('跨块选区被拒（块内坐标无从表达）', () => {
    const crossBlockEnd = PAGE_BODY.indexOf('其他段落。') + '其他段落。'.length;
    expect(() => createHighlight(subject, 'tangent-space', input({ blockEnd: crossBlockEnd })))
      .toThrow(/single Markdown block/i);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('半块选区被拒', () => {
    expect(() => createHighlight(subject, 'tangent-space', input({ blockStart: paraStart + 2 })))
      .toThrow();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('meta 页与不存在的页被拒', () => {
    expect(() => createHighlight(subject, 'index', input())).toThrow(/system page/i);
    expect(() => createHighlight(subject, 'missing', input())).toThrow(/not found/i);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

it('即使是合法块边界也不能用旧选区指纹把高亮固定到新正文', () => {
  expect(() => createHighlight(subject, 'tangent-space', input({ sourceVersion: 'a'.repeat(64) }))).toThrow(/changed/i);
  expect(mockCreate).not.toHaveBeenCalled();
});

it('链接文字位置随当前高亮一起保存，原来的引文仍可复制', () => {
  const linkPoint = { offset: 8, inset: 1 };
  const row = createHighlight(subject, 'tangent-space', input({ linkPoint }));
  expect(row.anchor).toMatchObject({ quote: 'TBN 基', occurrence: 0, linkPoint });
});
