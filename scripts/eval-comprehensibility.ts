/**
 * 可理解性评估基线脚本（难点锚定重构 P1 T0）。
 *
 * 用途：对一组 wiki 页面 markdown 文件按五维 rubric（难点展开度 / 案例可走通性 /
 * 推理连贯度 / 术语先定义后使用 / 结构完整性，1–5 整档）逐页调强模型打分，
 * 输出逐页分 + 汇总，为 writer/enricher prompt 改动提供前后对比数字。
 *
 * 定位：LLM 评分有噪音，只用于同源文档新旧链路的方向性对比（spec D8），
 * 不承诺绝对分数可比。指标纯函数见 src/server/eval/comprehensibility-metrics.ts。
 *
 * Usage:
 *   npm run eval:comprehensibility -- data/vault/wiki/general/foo.md [more.md ...] \
 *     [--out docs/eval-baselines/xxx.json] [--label pre-p1] [--compare before.json]
 *
 * LLM 路由：task key `eval:rubric`（llm-config.json 可选配置；缺省继承 defaults）。
 */

// 与 worker-entry 同款的 env 自加载：优先 .env.local（Next.js 惯例），回落 .env。
try { process.loadEnvFile('.env.local'); } catch { try { process.loadEnvFile(); } catch { /* no env file */ } }

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { z } from 'zod';
import {
  RUBRIC_DIMENSIONS,
  PageRubricScoreSchema,
  summarizeRubric,
  compareRubricSummaries,
  type PageRubricScore,
  type RubricSummary,
} from '../src/server/eval/comprehensibility-metrics';
import { generateStructuredOutput } from '../src/server/llm/provider-registry';

const LLMRubricSchema = PageRubricScoreSchema.omit({ slug: true });

const RUBRIC_SYSTEM_PROMPT = `You are a strict pedagogy reviewer for wiki teaching articles. Score ONE article on five dimensions, each an INTEGER from 1 (very poor) to 5 (excellent):

- difficultyExposition: Are the genuinely hard concepts actually explained (unpacked, derived, motivated) rather than merely asserted? A structurally complete page that stays shallow on its hard parts scores low.
- workedExamples: Do examples actually walk through concrete inputs, steps, and results a reader could follow and reproduce? Name-dropped or hand-wavy examples score low.
- stepContinuity: Can a reader follow the reasoning without unexplained leaps? Frequent "it follows that" jumps score low.
- termDefinition: Are terms defined (or linked) before first substantive use?
- structure: Is the article well organized (headings, flow, coherence)? This is a control dimension — do not let it dominate.

Judge only what is on the page. Do not reward length itself; reward whether a motivated learner could internalise the topic from this page alone. Put a one-or-two sentence justification in "comments" (mention the weakest dimension).`;

interface StoredResult {
  label: string;
  generatedAt: string;
  files: string[];
  pages: PageRubricScore[];
  summary: RubricSummary;
}

const StoredResultSchema = z.object({
  label: z.string(),
  generatedAt: z.string(),
  files: z.array(z.string()),
  pages: z.array(PageRubricScoreSchema),
  summary: z.object({
    pageCount: z.number(),
    byDimension: z.record(z.number()),
    overall: z.number(),
  }),
});

function parseArgs(argv: string[]): { files: string[]; out?: string; label: string; compare?: string } {
  const files: string[] = [];
  let out: string | undefined;
  let compare: string | undefined;
  let label = 'unlabeled';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') out = argv[++i];
    else if (a === '--label') label = argv[++i];
    else if (a === '--compare') compare = argv[++i];
    else files.push(a);
  }
  return { files, out, label, compare };
}

function stripFrontmatter(raw: string): string {
  if (!raw.startsWith('---')) return raw;
  const end = raw.indexOf('\n---', 3);
  if (end === -1) return raw;
  return raw.slice(end + 4).replace(/^\s+/, '');
}

async function main(): Promise<void> {
  const { files, out, label, compare } = parseArgs(process.argv.slice(2));
  if (files.length === 0) {
    console.error('用法：npm run eval:comprehensibility -- <page.md> [...] [--out x.json] [--label s] [--compare before.json]');
    process.exit(1);
  }

  console.log(`\n=== 可理解性 rubric 评估（${label}）：${files.length} 页 ===\n`);

  const pages: PageRubricScore[] = [];
  for (const file of files) {
    const slug = basename(file).replace(/\.md$/, '');
    const body = stripFrontmatter(readFileSync(file, 'utf-8'));
    const result = await generateStructuredOutput(
      'eval:rubric',
      LLMRubricSchema,
      RUBRIC_SYSTEM_PROMPT,
      `=== ARTICLE (${slug}) ===\n\n${body}`,
      undefined,
      { schemaRetries: 1 },
    );
    const scored: PageRubricScore = { slug, ...result };
    pages.push(scored);
    console.log(
      `  ${slug}: ${RUBRIC_DIMENSIONS.map((d) => `${d}=${scored.scores[d]}`).join(' ')}\n    ${scored.comments ?? ''}`,
    );
  }

  const summary = summarizeRubric(pages);
  console.log('');
  console.table(
    Object.fromEntries([
      ...RUBRIC_DIMENSIONS.map((d) => [d, summary.byDimension[d].toFixed(2)]),
      ['overall', summary.overall.toFixed(2)],
    ]),
  );

  if (compare) {
    const before = StoredResultSchema.parse(JSON.parse(readFileSync(compare, 'utf-8')));
    const delta = compareRubricSummaries(before.summary as RubricSummary, summary);
    console.log(`\n=== 与 ${before.label}（${before.generatedAt}）对比：after - before ===`);
    console.table(
      Object.fromEntries([
        ...RUBRIC_DIMENSIONS.map((d) => [d, delta.byDimension[d].toFixed(2)]),
        ['overall', delta.overall.toFixed(2)],
      ]),
    );
  }

  if (out) {
    const stored: StoredResult = { label, generatedAt: new Date().toISOString(), files, pages, summary };
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(stored, null, 2)}\n`, 'utf-8');
    console.log(`\n结果已写入 ${out}`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('评估失败：', err);
    process.exit(1);
  });
