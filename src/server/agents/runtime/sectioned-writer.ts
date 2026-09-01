import { z } from 'zod';
import type { AgentRunResult } from './agent-loop';
import { derivePageDepthTier } from '@/server/profile/difficulty';
import { DifficultyTierSchema } from '@/server/db/repos/difficulty-repo';

/**
 * P4 逐节深挖档（spec D4 二期）：深挖页 writer 由整页单发升级为
 * 「大纲（结构化）→ 逐节顺序生成（文本）→ 确定性拼装」。
 *
 * 连贯性机制（O5，Nick 拍板）：顺序生成 + 前节结尾——大纲负责全页叙事设计
 * （导语/每节 brief/贯穿例/术语约定），每节额外注入前一节结尾片段；页内不并行
 * （页间 fanout 仍并行），断点续传按节成立。
 */

export const OUTLINE_SKILL_ID = 'ingest-writer-outline';
export const SECTION_SKILL_ID = 'ingest-writer-section';
/** 注入给下一节的前节结尾片段长度（字符）。 */
export const SECTION_TAIL_CHARS = 600;

const OutlineSchema = z.object({
  lead: z.string().trim().min(1),
  sections: z.array(z.object({
    heading: z.string().trim().min(1),
    brief: z.string().trim().min(1),
  })).min(3).max(8),
  // provider 契约输出 string（空串=无贯穿例，anthropic strict schema 不接受 type union）；
  // zod 宽进 null 兼容旧 checkpoint，统一归一化为 null。
  runningExample: z.string().nullable().transform((v) => (v !== null && v.trim() === '' ? null : v)),
  terminology: z.array(z.object({ term: z.string(), usage: z.string() })),
}).refine(
  (o) => new Set(o.sections.map((s) => s.heading)).size === o.sections.length,
  { message: 'outline section headings must be unique' },
);

export type SectionedOutline = z.infer<typeof OutlineSchema>;

/**
 * 深挖档触发判定（范围：Nick 拍板 create-only）：create 语义（无 existingPageContent）
 * 且 plan 先验难度经 `derivePageDepthTier`（SD3 单一判定源）判为 deep。
 * ingest 时新页没有后验证据，先验即有效档——与 verifier 预算判定同函数。
 */
export function isSectionedDeepDiveItem(item: unknown, existingPageContent: string | undefined): boolean {
  if (existingPageContent !== undefined) return false;
  if (typeof item !== 'object' || item === null) return false;
  const difficulties = (item as { difficulties?: unknown }).difficulties;
  if (!Array.isArray(difficulties)) return false;
  const tiers = difficulties
    .map((d) => DifficultyTierSchema.safeParse((d as { difficulty?: unknown })?.difficulty))
    .filter((p) => p.success)
    .map((p) => p.data);
  return derivePageDepthTier(tiers) === 'deep';
}

/** 节级 checkpoint 的最小接口（orchestrator 传 ctx.checkpoint，测试可传轻量替身）。 */
export interface SectionedCheckpoint {
  getWriterOutline(slug: string): unknown | undefined;
  putWriterOutline(slug: string, outline: unknown): void;
  /** 缓存中的非法大纲需可撤销，否则 resume 命中缓存跳过 LLM → parse 必再失败 → 零 LLM 死循环（评审 I-1）。 */
  deleteWriterOutline?(slug: string): void;
  getWriterSection(slug: string, idx: number): string | undefined;
  putWriterSection(slug: string, idx: number, body: string): void;
}

export interface SectionedWriterResult extends Omit<AgentRunResult, 'output'> {
  /** 拼装后的整页 body 文本（交上层 assembleWriterPage 组装 frontmatter）。 */
  output: string;
}

/**
 * 深挖页逐节生成编排。失败语义：任一节抛错即页失败（fanout 既有 fail-fast），
 * 已完成节的 checkpoint 保留供 resume；`AgentCancelled` / `BudgetExceededError`
 * 作为控制流异常自然穿透（本函数不捕获任何错误）。
 */
export async function runSectionedWriterPage(opts: {
  /** 执行一个 skill：orchestrator 注入（绑定 childCtx 的 runAgentLoop 闭包）。 */
  runSkill: (skillId: string, input: unknown) => Promise<AgentRunResult>;
  slug: string;
  /** buildFanoutInput 产物（含 item 展开、relevantChunks、directives 等），逐节透传。 */
  baseInput: unknown;
  checkpoint: SectionedCheckpoint | undefined;
  emit: (event: string, message: string, data?: Record<string, unknown>) => void;
}): Promise<SectionedWriterResult> {
  const { runSkill, slug, checkpoint, emit } = opts;
  const base = typeof opts.baseInput === 'object' && opts.baseInput !== null
    ? (opts.baseInput as Record<string, unknown>)
    : {};

  let tokensUsed = 0;
  let stepCount = 0;
  let cacheHitTokens = 0;
  const absorb = (r: AgentRunResult) => {
    tokensUsed += r.tokensUsed;
    stepCount += r.stepCount;
    cacheHitTokens += r.cacheHitTokens;
  };

  // ── 大纲（结构化）：checkpoint 命中跳过 LLM；**parse 通过才落盘**（评审 I-1：
  // zod 比 provider 侧 JSON schema 严格，先落盘的非法大纲会让 resume 零 LLM 死循环）。
  let outline: SectionedOutline | undefined;
  const cachedOutline = checkpoint?.getWriterOutline(slug);
  if (cachedOutline !== undefined) {
    const cachedParsed = OutlineSchema.safeParse(cachedOutline);
    if (cachedParsed.success) {
      outline = cachedParsed.data;
    } else {
      // 历史残留的非法缓存：删条目重新生成，而非原样复现失败。
      emit('ingest:warn', `Cached outline for "${slug}" is invalid — discarding and regenerating`, { slug });
      checkpoint?.deleteWriterOutline?.(slug);
    }
  }
  if (outline === undefined) {
    const r = await runSkill(OUTLINE_SKILL_ID, base);
    absorb(r);
    const parsed = OutlineSchema.safeParse(r.output);
    if (!parsed.success) {
      throw new Error(`Sectioned writer for "${slug}": invalid outline — ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`);
    }
    outline = parsed.data;
    checkpoint?.putWriterOutline(slug, outline);
  }
  emit('ingest:outline', `Outlined "${slug}": ${outline.sections.length} section(s)${outline.runningExample ? ' with a running example' : ''}`, {
    slug, sections: outline.sections.length, runningExample: outline.runningExample !== null,
  });

  // ── 逐节顺序生成：前节结尾注入，checkpoint 命中复用 ─────────────────────
  const bodies: string[] = [];
  for (let i = 0; i < outline.sections.length; i++) {
    const section = outline.sections[i];
    let body = checkpoint?.getWriterSection(slug, i);
    if (body === undefined) {
      const previousSectionTail = i > 0 ? bodies[i - 1].slice(-SECTION_TAIL_CHARS) : undefined;
      const sectionInput: Record<string, unknown> = {
        ...base,
        outline,
        sectionIndex: i,
        sectionHeading: section.heading,
        sectionBrief: section.brief,
        ...(previousSectionTail !== undefined ? { previousSectionTail } : {}),
      };
      let lastRawPreview = '';
      const generateOnce = async (extra?: Record<string, unknown>): Promise<string> => {
        const r = await runSkill(SECTION_SKILL_ID, extra ? { ...sectionInput, ...extra } : sectionInput);
        absorb(r);
        const raw = typeof r.output === 'string' ? r.output : String(r.output ?? '');
        lastRawPreview = raw.slice(0, 200);
        return normalizeSectionBody(raw, section.heading);
      };
      body = await generateOnce();
      if (!body) {
        // 空产出重试一次（同 merge-update/quiz 护栏「重写一次再收口」范式）：
        // reasoning 模型偶发把输出预算全耗在思考上，直接 fail 会废掉整页已完成节。
        // rawPreview 供定位「模型到底吐了什么」（空串 / 只有标题行 / 非 string 输出）。
        emit('ingest:warn', `Section ${i} of "${slug}" came back empty — retrying once`, { slug, index: i, rawPreview: lastRawPreview });
        body = await generateOnce({
          emptyRetryNotice: 'Your previous attempt returned an EMPTY body. Output the section body text directly and completely this time.',
        });
      }
      if (!body) {
        throw new Error(
          `Sectioned writer for "${slug}": section ${i} ("${section.heading}") produced an empty body`
          + (lastRawPreview ? ` (raw output began: ${JSON.stringify(lastRawPreview.slice(0, 120))})` : ' (raw output was empty)'),
        );
      }
      checkpoint?.putWriterSection(slug, i, body);
    }
    bodies.push(body);
    emit('ingest:section', `Wrote section ${i + 1}/${outline.sections.length} of "${slug}": ${section.heading}`, {
      slug, index: i, total: outline.sections.length, heading: section.heading,
    });
  }

  // ── 确定性拼装：lead + 各节（系统加 `## heading`）────────────────────────
  const assembled = [
    outline.lead.trim(),
    ...outline.sections.map((s, i) => `## ${s.heading}\n\n${bodies[i]}`),
  ].join('\n\n');

  return { runId: `sectioned:${slug}`, output: assembled, tokensUsed, stepCount, cacheHitTokens };
}

/**
 * 节正文规范化：剥外层围栏假设由上层 assembleWriterPage 统一处理；这里只做
 * R3 防御——模型违反纪律自带节标题行时剥除（仅剥与本节 heading 相同的首行，保守）。
 */
function normalizeSectionBody(text: string, heading: string): string {
  let body = text.trim();
  const m = body.match(/^(#{1,6})\s+(.+?)\s*$/m);
  if (m && body.startsWith(m[0]) && m[2].trim() === heading) {
    body = body.slice(m[0].length).trim();
  }
  return body;
}
