import type { AugmentationLevel } from '@/lib/contracts';

/**
 * Per-call context shared by every wiki-generation prompt builder.
 *
 * `language` is required and globally configured via the settings dialog
 * (persisted to the `app_settings` table; read via `settings-repo.getWikiLanguage()`).
 * `subject` is optional and per-call; when present the builder also emits
 * subject-scoping rules.
 */
export interface PromptContext {
  language: string;
  subject?: SubjectContextLite;
}

/**
 * Structural-only mirror of the SubjectContext shape used by individual
 * prompt files. Decouples this module from any one prompt file's interface.
 */
export interface SubjectContextLite {
  slug: string;
  name: string;
  description?: string;
}

/**
 * Renders a strongly-worded "OUTPUT LANGUAGE" block for the top of a user
 * prompt. Forbids translating identifiers (slugs, wikilink targets,
 * frontmatter keys, code), since translating them would silently break the
 * wiki graph.
 */
export function renderLanguageDirective(language: string): string {
  return [
    '=== OUTPUT LANGUAGE ===',
    `All natural-language content (page bodies, summaries, descriptions, log entries, citations, lint findings) MUST be written in **${language}**.`,
    '',
    'Do NOT translate or alter:',
    '- Slugs / page identifiers (kebab-case ASCII)',
    '- [[wikilink]] target names — keep them byte-for-byte identical to existing pages',
    '- Frontmatter keys (e.g. `title`, `tags`, `aliases`)',
    '- Code blocks and inline `code`',
    '- Proper nouns, library names, and APIs that have no idiomatic translation',
    '',
    `If the source document is in a different language, translate the substantive content into ${language} for the wiki, but preserve identifiers as above.`,
    '=== END OUTPUT LANGUAGE ===',
  ].join('\n');
}

/**
 * 渲染「AUGMENTATION LEVEL」块，注入 enricher user prompt，调节 callout 密度/深度。
 * `off` 不走 enricher（service 层直接跳过该阶段），故此函数只接 light/standard/deep。
 */
export function renderAugmentationDirective(level: 'light' | 'standard' | 'deep'): string {
  const guidance: Record<typeof level, string> = {
    light:
      'Add ONLY the 1–2 highest-value study-aid callouts per major section — prioritise a [!quiz] self-test or a [!pitfall]. Keep it sparse; most sections get none.',
    standard:
      'Add study-aid callouts where they genuinely help: a [!quiz], a [!pitfall], a [!background] prerequisite, or a [!diagram] at points of difficulty. Balanced, non-repetitive coverage.',
    deep:
      'DEEP MODE. Be generous where readers need practice with distinct hard steps. Existing study aids count toward coverage. Prefer a [!quiz] that applies a principle, a [!pitfall] that diagnoses an error, or a [!background] or [!diagram] that resolves a genuine obstacle. Skip repetitions.',
  };
  return [
    '=== AUGMENTATION LEVEL ===',
    guidance[level],
    "Regardless of level: verification is selective. Check your additions and never alter the article's prose.",
    '=== END AUGMENTATION LEVEL ===',
  ].join('\n');
}

/**
 * 渲染「EXPOSITION DEPTH」块，注入 writer user prompt，决定讲解深度。
 * 与 renderAugmentationDirective 对称，但接收全部四档：`off` 退回纯忠实渲染
 *（规划、大纲、写作共用，不按难点建议补算或添加案例），其余档递增讲解力度。
 */
export function renderExpositionDirective(level: AugmentationLevel): string {
  if (level === 'off') {
    return [
      '=== EXPOSITION DEPTH ===',
      'FAITHFUL MODE: render ONLY what the source chunks contain. Do NOT add background, analogies, derivations, examples, or any knowledge not present in the chunks. Write plain, accurate, well-structured encyclopedic prose. No callouts. ' +
        'For new material, this mode overrides teaching requests in the plan, difficulty notes, outline, terminology and example. ' +
        'They are organizational aids, never evidence. ' +
        'Use only explicit facts and explanations from the supplied source chunks. ' +
        'Do not compute additional results, generalize from one case or ask a later stage to do so. ' +
        'When outlining, leave runningExample empty unless the source already contains that example.',
      '=== END EXPOSITION DEPTH ===',
    ].join('\n');
  }
  // 难点定向（P1）：深度是分配问题不是音量问题——预算砸在 difficulties 标注的难点上，
  // 档位只调节「非难点部分的基线深度」与「难点展开的上限」，不再给成分 checklist
  //（checklist 会让模型每样来一点、哪样都不深，见 docs/specs/2026-09-01-*.md 根因 1）。
  const guidance: Record<'light' | 'standard' | 'deep', string> = {
    light:
      'Explain for understanding but stay concise. Flagged hard concepts (the `difficulties` input) still get a real explanation in their requested forms; everything else stays brief. Add outside knowledge only when it removes a real obstacle.',
    standard:
      'Write a self-contained teaching article. Allocate depth by the `difficulties` input: flagged concepts get the full treatment their explainForms ask for (step-by-step derivations, walked-through concrete examples, load-bearing analogies); unflagged material gets competent, economical coverage. Draw on your own knowledge to fill gaps the source leaves, staying correct and on-topic. Depth goes to the hard parts — do not pad easy material to look thorough.',
    deep:
      'DEEP MODE. Write a self-contained article. Fully explain the flagged difficulties through derivations, misconceptions and multiple worked examples of increasing difficulty where each adds a distinct insight. Build on what is already explained. Reuse intermediate results and connect each step to its consequence. Use your own knowledge to fill genuine gaps.',
  };
  return [
    '=== EXPOSITION DEPTH ===',
    guidance[level],
    'Verification is selective. Check each inference as you write and qualify uncertain claims. Never translate slugs, [[wikilink]] targets, frontmatter keys, or code.',
    '=== END EXPOSITION DEPTH ===',
  ].join('\n');
}

/**
 * 提示词来源（`kind === 'prompt'`）的输入不是原文而是用户确认过的简报。
 * 渲染「SOURCE IS A BRIEF」块：planner 直接看到（作 `sourceDirective`），writer 以它
 * 取代按档位的 `expositionDirective`——简报本身就是深度与范围的说明，faithful 档在此无意义。
 */
export function renderBriefExpansionDirective(): string {
  return [
    '=== SOURCE IS A BRIEF ===',
    'The source chunks are NOT a document to summarise. They are a short brief the user wrote and confirmed: the scope, key concepts, intended reader and questions the pages must answer.',
    'Treat the brief as the specification. Plan pages that cover the scope it describes, then write each page from your own knowledge at the depth the brief asks for: full explanations, mechanisms, worked examples and trade-offs — the brief itself is never the content.',
    'Do NOT restate, paraphrase or quote the brief as if it were source material, and do not mention that you were given a brief.',
    'Use the brief to choose what to explain. Base factual claims on available evidence and qualify any uncertainty. For an update, integrate just the missing explanation into the existing article.',
    'Stay inside the scope the brief defines. Where the brief names a reader or depth, follow it; otherwise write for a motivated practitioner.',
    'Verification is selective. Check your reasoning and state uncertainties explicitly. Never translate slugs, [[wikilink]] targets, frontmatter keys, or code.',
    '=== END SOURCE IS A BRIEF ===',
  ].join('\n');
}
