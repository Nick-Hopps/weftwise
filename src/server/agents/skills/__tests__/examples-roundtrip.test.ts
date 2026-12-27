// 真实 examples/skills/ 文件的 round-trip 测试
// 目标：examples 里的 frontmatter/outputSchema 损坏时测试即红
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { loadSkillsFromDir } from '../loader';

const EXAMPLES_DIR = join(__dirname, '../../../../..', 'examples/skills');

describe('examples/skills round-trip', () => {
  it('所有 ingest skill 均可成功加载（无 degraded）', async () => {
    const { skills, degraded } = await loadSkillsFromDir(EXAMPLES_DIR);
    expect(degraded).toEqual([]);
    expect(skills.length).toBeGreaterThanOrEqual(3);
  });

  it('ingest-planner version >= 2 且 outputSchema 含必填 sourceRefs', async () => {
    const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
    const planner = skills.find((s) => s.id === 'ingest-planner');
    expect(planner).toBeDefined();
    expect(planner!.version).toBeGreaterThanOrEqual(2);
    expect(planner!.outputSchema).toBeDefined();

    // outputSchema 必须接受含 sourceRefs 的 plan 结构
    const valid = planner!.outputSchema!.safeParse({
      plan: {
        pages: [
          {
            slug: 'test-page',
            title: 'Test',
            summary: 'A test page',
            sourceRefs: [{ sourceId: 'src1', chunkIds: ['c0'] }],
          },
        ],
      },
    });
    expect(valid.success).toBe(true);

    // sourceRefs 必填：缺失时应解析失败
    const invalid = planner!.outputSchema!.safeParse({
      plan: {
        pages: [{ slug: 'test-page', title: 'Test', summary: 'A test page' }],
      },
    });
    expect(invalid.success).toBe(false);
  });

  it('ingest-writer v7 起无 outputSchema（文本产出，entry 由 orchestrator 组装）', async () => {
    const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
    const writer = skills.find((s) => s.id === 'ingest-writer');
    expect(writer).toBeDefined();
    expect(writer!.version).toBeGreaterThanOrEqual(7);
    // 无 outputSchema + 有 tools → agent-loop 走 generateText 文本路径；
    // {action,path,content} 的组装职责移交 runtime/assemble-writer-page.ts。
    expect(writer!.outputSchema).toBeUndefined();
    expect(writer!.tools).toContain('wiki.read');
  });

  it('ingest-reviewer 已移除（commit 上移到 service 层，不再有 tool-using 审校阶段）', async () => {
    const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
    expect(skills.find((s) => s.id === 'ingest-reviewer')).toBeUndefined();
  });

  it('ingest-indexer 已移除（T2.1：index/log 改确定性渲染，见 wiki/meta-pages.ts，不再走 LLM）', async () => {
    const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
    expect(skills.find((s) => s.id === 'ingest-indexer')).toBeUndefined();
  });

  it('ingest-chunk-summarizer 可加载、tools 为空、且不设 maxTokens 上限', async () => {
    const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
    const summarizer = skills.find((s) => s.id === 'ingest-chunk-summarizer');
    expect(summarizer).toBeDefined();
    expect(summarizer!.tools).toEqual([]);
    // 不给 structured-output 的 map 步设输出上限：截断会产出残缺 JSON（finishReason:length →
    // "No object generated"），234 块里任一截断都会让整个 ingest 失败。简洁靠提示词约束，不靠硬截断。
    expect(summarizer!.model?.maxTokens).toBeUndefined();
  });
});

describe('ingest-verifier-triage / -apply (⑨)', () => {
  it('both load with version >= 1 and outputSchema', async () => {
    const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
    const triage = skills.find((s) => s.id === 'ingest-verifier-triage');
    const apply = skills.find((s) => s.id === 'ingest-verifier-apply');
    expect(triage).toBeDefined();
    expect(apply).toBeDefined();
    expect(triage!.version).toBeGreaterThanOrEqual(1);
    expect(apply!.version).toBeGreaterThanOrEqual(1);
    expect(triage!.outputSchema).toBeDefined();
    expect(apply!.outputSchema).toBeDefined();
  });

  it('筛选必须返回本地修订和外查列表，拒绝缺少查询或来源摘录的项', async () => {
    const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
    const triage = skills.find((s) => s.id === 'ingest-verifier-triage')!;
    expect(triage.outputSchema!.safeParse({ doubtfulClaims: [], edits: [] }).success).toBe(true);
    expect(triage.outputSchema!.safeParse({ doubtfulClaims: [] }).success).toBe(false);
    const edit = { before: 'a', after: 'b', kind: 'source' };
    expect(triage.outputSchema!.safeParse({ doubtfulClaims: [], edits: [edit] }).success).toBe(false);
    expect(triage.outputSchema!.safeParse({
      edits: [{ ...edit, quote: 'b' }],
      doubtfulClaims: [{ excerpt: 'e', query: 'q', reason: 'r' }],
    }).success).toBe(true);
    expect(triage.outputSchema!.safeParse({
      edits: [],
      doubtfulClaims: [{ excerpt: 'e', reason: 'r' }],
    }).success).toBe(false);
  });

  it('内置网页核查只交回定位修改和实际网址、摘录，不再重写全页', async () => {
    const { skills } = await loadSkillsFromDir(EXAMPLES_DIR);
    const apply = skills.find((s) => s.id === 'ingest-verifier-apply')!;
    const edit = { before: 'a', after: 'b', citations: [{ url: 'https://a.com', quote: 'b' }] };
    expect(apply.outputSchema!.safeParse({ edits: [edit] }).success).toBe(true);
    expect(apply.outputSchema!.safeParse({ edits: [] }).success).toBe(true);
    expect(apply.outputSchema!.safeParse({ edits: [{ ...edit, citations: [{ url: 'u' }] }] }).success).toBe(false);
    expect(apply.outputSchema!.safeParse({ edits: [{ ...edit, citations: [{ quote: 'b' }] }] }).success).toBe(false);
    expect(apply.outputSchema!.safeParse({
      action: 'update', path: 'p', content: 'c', citedSources: [{ url: 'u' }],
    }).success).toBe(false);
  });
});
