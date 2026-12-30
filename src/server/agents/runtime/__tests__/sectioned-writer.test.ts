import { describe, expect, it, vi } from 'vitest';
import {
  isSectionedDeepDiveItem,
  runSectionedWriterPage,
  SECTION_TAIL_CHARS,
  type SectionedOutline,
} from '../sectioned-writer';
import type { AgentRunResult } from '../agent-loop';

const OUTLINE: SectionedOutline = {
  lead: '这是导语段落。',
  sections: [
    { heading: '基础', brief: '讲基础' },
    { heading: '机制', brief: '讲机制' },
    { heading: '应用', brief: '讲应用' },
  ],
  runningExample: '以 2×2 矩阵 [[2,0],[0,3]] 为例',
  terminology: [{ term: 'eigenvalue', usage: '特征值' }],
};

function ok(output: unknown): AgentRunResult {
  return { runId: 'r', output, tokensUsed: 10, stepCount: 1, cacheHitTokens: 0 };
}

function makeRunSkill(outline: unknown, sectionBodies: string[]) {
  const calls: Array<{ skillId: string; input: Record<string, unknown> }> = [];
  let sectionIdx = 0;
  const runSkill = vi.fn(async (skillId: string, input: unknown) => {
    calls.push({ skillId, input: input as Record<string, unknown> });
    if (skillId === 'ingest-writer-outline') return ok(outline);
    return ok(sectionBodies[sectionIdx++]);
  });
  return { runSkill, calls };
}

const BASE = { subjectSlug: 'general', languageDirective: 'Chinese' };

describe('isSectionedDeepDiveItem', () => {
  it('create 且含 high 先验 → true', () => {
    expect(isSectionedDeepDiveItem(
      { slug: 'a', difficulties: [{ concept: 'x', difficulty: 'high' }] },
      undefined,
    )).toBe(true);
  });
  it('update 语义（有 existingContent）恒 false', () => {
    expect(isSectionedDeepDiveItem(
      { slug: 'a', difficulties: [{ concept: 'x', difficulty: 'high' }] },
      '# 已有正文',
    )).toBe(false);
  });
  it('无 high 先验 / 无 difficulties / 非法档位 → false', () => {
    expect(isSectionedDeepDiveItem({ slug: 'a', difficulties: [{ concept: 'x', difficulty: 'medium' }] }, undefined)).toBe(false);
    expect(isSectionedDeepDiveItem({ slug: 'a' }, undefined)).toBe(false);
    expect(isSectionedDeepDiveItem({ slug: 'a', difficulties: [{ concept: 'x', difficulty: 'HIGH!!' }] }, undefined)).toBe(false);
  });
});

describe('runSectionedWriterPage', () => {
  it('大纲一次 + 每节一次按序调用，节输入含大纲/本节 brief/前节结尾，拼装形状正确', async () => {
    const { runSkill, calls } = makeRunSkill(OUTLINE, ['基础正文。'.repeat(200), '机制正文。', '应用正文。']);
    const r = await runSectionedWriterPage({
      runSkill, slug: 'eigen', baseInput: BASE, checkpoint: undefined, emit: vi.fn(),
    });

    expect(calls.map((c) => c.skillId)).toEqual([
      'ingest-writer-outline', 'ingest-writer-section', 'ingest-writer-section', 'ingest-writer-section',
    ]);
    // 节输入契约
    const s0 = calls[1].input;
    expect(s0.outline).toEqual(OUTLINE);
    expect(s0.sectionIndex).toBe(0);
    expect(s0.sectionHeading).toBe('基础');
    expect(s0.sectionBrief).toBe('讲基础');
    expect(s0.previousSectionTail).toBeUndefined();
    // 顺序性：第 1 节看到第 0 节结尾，且长度受 SECTION_TAIL_CHARS 限制
    const s1 = calls[2].input;
    expect(typeof s1.previousSectionTail).toBe('string');
    expect((s1.previousSectionTail as string).length).toBeLessThanOrEqual(SECTION_TAIL_CHARS);
    expect(('基础正文。'.repeat(200)).endsWith(s1.previousSectionTail as string)).toBe(true);
    // 拼装：lead + ## 标题 + 节正文
    const body = r.output;
    expect(body).toContain('这是导语段落。');
    expect(body).toContain('## 基础');
    expect(body).toContain('## 机制');
    expect(body.indexOf('## 基础')).toBeLessThan(body.indexOf('## 机制'));
    // token 聚合
    expect(r.tokensUsed).toBe(40);
  });

  it('首引在前节尾部之外，断点续写仍能按完整大纲区分同一来源的两个片段', async () => {
    const outline = {
      ...OUTLINE,
      sections: [
        { heading: '基础', brief: '首次链接手册第 1 节。' },
        { heading: '机制', brief: '按手册第 1 节解释，只标明节号。' },
        { heading: '应用', brief: '首次链接手册第 2 节。' },
      ],
    };
    const source = 'https://example.org/manual';
    const relevantChunks = [{ id: 'c0', text: `手册第 1 节 ${source}#s1，第 2 节 ${source}#s2` }];
    const first = `[手册](${source}#s1)\n\n` + '甲'.repeat(SECTION_TAIL_CHARS + 1);
    const checkpoint = {
      getWriterOutline: () => outline,
      putWriterOutline: vi.fn(),
      getWriterSection: (_: string, i: number) => i === 0 ? first : undefined,
      putWriterSection: vi.fn(),
    };
    const { runSkill, calls } = makeRunSkill(outline, ['机制正文', '应用正文']);
    await runSectionedWriterPage({
      runSkill, slug: 'eigen', checkpoint, emit: vi.fn(),
      baseInput: { ...BASE, relevantChunks },
    });
    expect(calls).toHaveLength(2);
    expect(calls[0].input.previousSectionTail).not.toContain(source);
    for (const { input } of calls) expect(input.relevantChunks).toEqual(relevantChunks);
    expect(calls[0].input).toMatchObject({ outline, sectionBrief: outline.sections[1].brief });
    expect(calls[1].input).toMatchObject({ outline, sectionBrief: outline.sections[2].brief });
  });

  it('节正文若自带本节标题行，拼装时剥除不重复', async () => {
    const { runSkill } = makeRunSkill(OUTLINE, ['## 基础\n\n正文甲', '# 机制\n正文乙', '正文丙']);
    const r = await runSectionedWriterPage({
      runSkill, slug: 'eigen', baseInput: BASE, checkpoint: undefined, emit: vi.fn(),
    });
    expect((r.output.match(/## 基础/g) ?? []).length).toBe(1);
    expect((r.output.match(/#+ 机制/g) ?? []).length).toBe(1);
    expect(r.output).toContain('正文乙');
  });

  it('checkpoint 中残留非法大纲 → 删条目重新生成，不死循环（评审 I-1）', async () => {
    const badCached = { ...OUTLINE, sections: [OUTLINE.sections[0], OUTLINE.sections[0], OUTLINE.sections[1]] }; // 重复 heading
    const outlineStore = new Map<string, unknown>([['eigen', badCached]]);
    const checkpoint = {
      getWriterOutline: (slug: string) => outlineStore.get(slug),
      putWriterOutline: vi.fn((slug: string, o: unknown) => { outlineStore.set(slug, o); }),
      deleteWriterOutline: vi.fn((slug: string) => { outlineStore.delete(slug); }),
      getWriterSection: () => undefined,
      putWriterSection: vi.fn(),
    };
    const { runSkill, calls } = makeRunSkill(OUTLINE, ['a', 'b', 'c']);
    const r = await runSectionedWriterPage({
      runSkill, slug: 'eigen', baseInput: BASE, checkpoint, emit: vi.fn(),
    });
    expect(checkpoint.deleteWriterOutline).toHaveBeenCalledWith('eigen');
    expect(calls[0].skillId).toBe('ingest-writer-outline'); // 重新生成而非直接失败
    expect(r.output).toContain('## 基础');
  });

  it('新生成大纲 parse 失败 → 不落 checkpoint 且抛错', async () => {
    const bad = { ...OUTLINE, sections: OUTLINE.sections.slice(0, 2) };
    const checkpoint = {
      getWriterOutline: () => undefined,
      putWriterOutline: vi.fn(),
      deleteWriterOutline: vi.fn(),
      getWriterSection: () => undefined,
      putWriterSection: vi.fn(),
    };
    const { runSkill } = makeRunSkill(bad, []);
    await expect(runSectionedWriterPage({
      runSkill, slug: 'eigen', baseInput: BASE, checkpoint, emit: vi.fn(),
    })).rejects.toThrow(/outline/i);
    expect(checkpoint.putWriterOutline).not.toHaveBeenCalled();
  });

  it('大纲不合法（节数 <3）→ 抛错', async () => {
    const bad = { ...OUTLINE, sections: OUTLINE.sections.slice(0, 2) };
    const { runSkill } = makeRunSkill(bad, ['a', 'b']);
    await expect(runSectionedWriterPage({
      runSkill, slug: 'eigen', baseInput: BASE, checkpoint: undefined, emit: vi.fn(),
    })).rejects.toThrow(/outline/i);
  });

  it('节正文为空 → 带提示重试一次，重试产出非空则页成功', async () => {
    const { runSkill, calls } = makeRunSkill(OUTLINE, ['正文甲', '   ', '重试后的正文', '正文丙']);
    const r = await runSectionedWriterPage({
      runSkill, slug: 'eigen', baseInput: BASE, checkpoint: undefined, emit: vi.fn(),
    });
    // outline + 4 次节调用（第 1 节空 → 重试一次）
    expect(calls).toHaveLength(5);
    const retry = calls[3].input;
    expect(retry.sectionIndex).toBe(1);
    expect(typeof retry.emptyRetryNotice).toBe('string');
    expect(r.output).toContain('重试后的正文');
  });

  it('节正文重试后仍空 → 抛错（不产出残页）', async () => {
    const { runSkill } = makeRunSkill(OUTLINE, ['正文', '   ', '', '正文']);
    await expect(runSectionedWriterPage({
      runSkill, slug: 'eigen', baseInput: BASE, checkpoint: undefined, emit: vi.fn(),
    })).rejects.toThrow(/empty/i);
  });

  it('checkpoint 命中：大纲与已完成节跳过 LLM，仅生成缺失节', async () => {
    const outlineStore = new Map<string, unknown>([['eigen', OUTLINE]]);
    const sectionStore = new Map<string, string>([['eigen::0', '缓存的基础正文']]);
    const checkpoint = {
      getWriterOutline: (slug: string) => outlineStore.get(slug),
      putWriterOutline: vi.fn(),
      getWriterSection: (slug: string, i: number) => sectionStore.get(`${slug}::${i}`),
      putWriterSection: vi.fn(),
    };
    const { runSkill, calls } = makeRunSkill(OUTLINE, ['机制正文', '应用正文']);
    const r = await runSectionedWriterPage({
      runSkill, slug: 'eigen', baseInput: BASE, checkpoint, emit: vi.fn(),
    });
    // outline 不调、第 0 节不调；只调 1、2 两节
    expect(calls.map((c) => c.skillId)).toEqual(['ingest-writer-section', 'ingest-writer-section']);
    expect(calls[0].input.sectionIndex).toBe(1);
    // 第 1 节的前节结尾来自缓存节
    expect(calls[0].input.previousSectionTail).toBe('缓存的基础正文');
    expect(r.output).toContain('缓存的基础正文');
    // 新生成节落 checkpoint
    expect(checkpoint.putWriterSection).toHaveBeenCalledWith('eigen', 1, '机制正文');
  });
});
