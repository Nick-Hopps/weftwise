/**
 * 「所有会写回 vault 正文的 prompt 都必须禁 `\(…\)` / `\[…\]`」的看门测试。
 *
 * 2026-09-03 的归一化 spec 有一条 P1「prompt 加固」，但只写进了 explain-card 一条路径，
 * 真正写正文的 writer / enricher / fix / merge / split / supplement 全被漏掉——linear-algebra
 * 那批页面因此整页公式渲染失败。落库侧归一已经兜住了后果，这条测试兜住**原因**：
 * 新增写正文的 prompt 时，这里会提醒你把条款带上。
 * 见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md`。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { EXPLAIN_CARD_SYSTEM_PROMPT } from '../explain-card-prompt';
import { MERGE_SYSTEM_PROMPT } from '../merge-prompt';
import { SPLIT_SYSTEM_PROMPT } from '../split-prompt';
import { CURATE_AGENTIC_SYSTEM_PROMPT } from '../curate-prompt';
import { buildFixAgenticSystemPrompt } from '../fix-prompt';

const SKILLS_DIR = join(__dirname, '../../../../..', 'examples/skills');

/**
 * 条款的不可缺半边：正面指定 `$`，反面点名 `\(` / `\[`；
 * 以及 2026-09-16 补的围栏独占行要求——必须带 `$$\begin{aligned}` 这个具体反例，
 * 「on their own lines」这几个字模型已经视而不见过一次（cramers-rule 后半篇因此消失）。
 * 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md`。
 */
function assertRule(label: string, text: string) {
  expect(text, `${label} 缺少 $ 定界符的正面要求`).toMatch(/\$…\$/);
  expect(text, `${label} 缺少对 \\( / \\[ 的点名禁止`).toMatch(/\\\(…\\\)/);
  expect(text, `${label} 缺少对 \\[ 的点名禁止`).toMatch(/\\\[…\\\]/);
  expect(text, `${label} 缺少「$$ 围栏独占一行」的要求`).toMatch(/alone on (?:its|their) own line/);
  expect(text, `${label} 缺少 $$\\begin{aligned} 同行的具体反例`).toMatch(/\$\$\\begin\{aligned\}/);
}

describe('写正文的 prompt 必须禁用 LaTeX 原生定界符', () => {
  it.each([
    'ingest-writer',
    'ingest-writer-outline',
    'ingest-writer-section',
    'ingest-enricher',
    'reenrich-supplement',
  ])('skill %s', (id) => {
    assertRule(id, readFileSync(join(SKILLS_DIR, `${id}.md`), 'utf8'));
  });

  it.each([
    ['explain-card', EXPLAIN_CARD_SYSTEM_PROMPT],
    ['merge', MERGE_SYSTEM_PROMPT],
    ['split', SPLIT_SYSTEM_PROMPT],
    // curate 自己不重写整页，但它持有 `wiki_patch`——补链时会往正文写一句新 prose。
    ['curate', CURATE_AGENTIC_SYSTEM_PROMPT],
  ])('prompt %s', (label, text) => {
    assertRule(label, text);
  });

  // fix 的两种形态（是否允许通用正文改写）走同一段 Rules，两条都钉住。
  it.each([true, false])('prompt fix（allowGeneralEdits=%s）', (allowGeneralEdits) => {
    assertRule('fix', buildFixAgenticSystemPrompt(allowGeneralEdits));
  });
});
