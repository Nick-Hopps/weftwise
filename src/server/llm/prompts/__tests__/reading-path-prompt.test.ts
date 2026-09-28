import { describe, expect, it } from 'vitest';
import {
  buildFullOrderUserPrompt,
  buildPathSummaryUserPrompt,
  buildPlacementUserPrompt,
  FULL_ORDER_SYSTEM_PROMPT,
  FullOrderSchema,
  PATH_SUMMARY_BODY_CHAR_LIMIT,
  PATH_SUMMARY_SYSTEM_PROMPT,
  PathSummarySchema,
  PLACEMENT_SYSTEM_PROMPT,
  PlacementSchema,
} from '../reading-path-prompt';

const ctx = { language: '简体中文', subject: { slug: 'music', name: '基础乐理', description: '吉他新手乐理' } };

describe('pathSummary prompt', () => {
  it('带语言指令、标题与正文，要求一句话且不渲染', () => {
    const prompt = buildPathSummaryUserPrompt({ title: '音程', body: '两音之间的距离……' }, ctx);
    expect(prompt).toContain('=== OUTPUT LANGUAGE ===');
    expect(prompt).toContain('简体中文');
    expect(prompt).toContain('音程');
    expect(prompt).toContain('两音之间的距离');
    expect(PATH_SUMMARY_SYSTEM_PROMPT).toMatch(/one sentence/i);
    expect(PATH_SUMMARY_SYSTEM_PROMPT).toMatch(/prerequisite|depends on/i);
    expect(PATH_SUMMARY_SYSTEM_PROMPT).toMatch(/\[\[wikilinks\]\]/);
  });

  it('正文超长时截断并注明', () => {
    const body = 'x'.repeat(PATH_SUMMARY_BODY_CHAR_LIMIT + 500);
    const prompt = buildPathSummaryUserPrompt({ title: 't', body }, ctx);
    expect(prompt).not.toContain('x'.repeat(PATH_SUMMARY_BODY_CHAR_LIMIT + 1));
    expect(prompt).toMatch(/truncated/i);
  });

  it('schema 要求非空字符串', () => {
    expect(PathSummarySchema.safeParse({ pathSummary: '' }).success).toBe(false);
    expect(PathSummarySchema.safeParse({ pathSummary: '讲音程' }).success).toBe(true);
  });
});

describe('整体重排 prompt', () => {
  const input = {
    currentOrder: ['pitch', 'fretboard'],
    items: [
      { slug: 'pitch', title: '音名与半音', pathSummary: '入门：音名、半音全音' },
      { slug: 'fretboard', title: '指板音位', pathSummary: '依赖音名，讲指板找音' },
      { slug: 'intervals', title: '音程', pathSummary: '依赖半音，为和弦铺路' },
    ],
    newSlugs: ['intervals'],
  };

  it('按当前顺序列出旧页、标出新页，并给出主题上下文', () => {
    const prompt = buildFullOrderUserPrompt(input, ctx);
    expect(prompt).toContain('基础乐理');
    expect(prompt.indexOf('pitch')).toBeLessThan(prompt.indexOf('fretboard'));
    expect(prompt).toMatch(/intervals[^\n]*NEW|NEW[^\n]*intervals/);
    expect(prompt).toContain('依赖半音，为和弦铺路');
  });

  it('系统指令要求最小改动、只输出给定 slug、不编号', () => {
    expect(FULL_ORDER_SYSTEM_PROMPT).toMatch(/only when (it is )?(clearly )?necessary|minimal/i);
    expect(FULL_ORDER_SYSTEM_PROMPT).toMatch(/exactly the given slugs|only the slugs/i);
    expect(FULL_ORDER_SYSTEM_PROMPT).toMatch(/do not number/i);
  });

  it('schema 为 slug 数组', () => {
    expect(FullOrderSchema.safeParse({ order: ['a', 'b'] }).success).toBe(true);
    expect(FullOrderSchema.safeParse({ order: 'a' }).success).toBe(false);
  });
});

describe('锚点插入 prompt', () => {
  it('按当前顺序列出锚点（仅 slug + 标题）与新页摘要', () => {
    const prompt = buildPlacementUserPrompt(
      {
        anchors: [
          { slug: 'pitch', title: '音名与半音' },
          { slug: 'scales', title: '大调音阶' },
        ],
        newItems: [{ slug: 'intervals', title: '音程', pathSummary: '依赖半音，为和弦铺路' }],
      },
      ctx,
    );
    expect(prompt.indexOf('pitch')).toBeLessThan(prompt.indexOf('scales'));
    expect(prompt).toContain('依赖半音，为和弦铺路');
    expect(PLACEMENT_SYSTEM_PROMPT).toMatch(/null/);
  });

  it('schema 接受 after=null 与 after=slug', () => {
    expect(
      PlacementSchema.safeParse({ placements: [{ slug: 'x', after: null }, { slug: 'y', after: 'x' }] }).success,
    ).toBe(true);
  });
});
