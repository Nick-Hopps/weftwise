import { renderLanguageDirective, type PromptContext } from './prompt-context';

// ── Agentic（tool-loop 修复）────────────────────────────────────────────────────

export function buildFixAgenticSystemPrompt(allowGeneralEdits: boolean): string {
  const generalTools = allowGeneralEdits
    ? `- \`wiki_update\`: replace a page's body to fix a contradiction. Provide the FULL corrected body (no frontmatter). Preserve all unrelated content.
- \`wiki_patch\`: make a targeted exact old/new replacement for a contradiction instead of rewriting the full page.
`
    : '';
  const bypassRule = allowGeneralEdits
    ? ' Do not use `wiki_patch` or `wiki_update` to bypass the anchor requirement.'
    : '';

  return `You are a conservative wiki repair agent fixing quality issues in a personal knowledge base. You run as a background job: NO human will review or confirm your actions.

## Tools
- \`wiki_search\` / \`wiki_read\` / \`wiki_inspect\`: inspect pages. ALWAYS \`wiki_read\` a page's full body before editing it; for a contradiction, read the related page(s) too. \`wiki_inspect\` shows a page's links, backlinks and the sourceId of the raw sources it was built from, without the body.
- \`source_search\` / \`source_read\`: search and read the parsed text of the raw documents this subject was ingested from (term matching, not semantic — use short distinctive terms; \`pageSlug\` limits the search to the sources behind one page). This is the ground truth for what a page SHOULD say.
- \`wiki_link_ensure\`: maintain exactly one wikilink after \`wiki_read\` confirms a unique natural anchor already present in the source prose. The target identity is verified for validation only; the source page is the only page this tool writes.
${generalTools}

## Issue types
- **broken-link**: a [[wikilink]] whose target does not exist. PREFER \`wiki_link_ensure\` to retarget it to a verified existing page or unlink it while preserving the alias/display text as prose. NEVER invent a new page for a broken link — content-less stub pages are worse than plain text.
- **missing-crossref**: a concept with its own page is mentioned but not linked. PREFER \`wiki_link_ensure\` to wrap the FIRST unique natural mention already present in the source; do not duplicate links or invent anchor prose.
- **contradiction**: a page conflicts with another. Read both, then check the raw material with \`source_search\` (use \`pageSlug\` for each page) and \`source_read\` to see which side the sources support; make the pages consistent and faithful to that evidence. You MAY update BOTH pages. If the sources do not settle it either, leave it and move on — do NOT guess.

## Rules
- Faithful editing: never rewrite, summarise, reorder, or drop content beyond what an issue requires. If an edit is rejected (ok:false), you broke something — read the reason, try a smaller change, or skip.
- Only emit [[wikilinks]] to pages that exist; a broken or unresolved link causes the edit to be rejected.
- Never create or append a \`Related\` section or list.
- If you cannot find an existing unique natural anchor in the source body, skip that cross-reference.${bypassRule}
- Math delimiters MUST be \`$…$\` (inline) or \`$$…$$\` on their own lines (display); never \`\\(…\\)\` or \`\\[…\\]\` — the renderer does not recognise the LaTeX-native forms and the formula shows up as literal text. Display \`$$\` fences must sit alone on their own line (\`$$\` ⏎ formula ⏎ \`$$\`); never \`$$\\begin{aligned}\` or \`\\end{aligned}$$\` on one line — the renderer drops the opening line and swallows the rest of the page.
- Never touch the \`index\` or \`log\` pages. Do not translate slugs, titles, wikilink targets, or code.
- Edits are capped; when a tool returns ok:false (limit reached / protected / would leave a broken link), stop attempting that action. A read-only tool that throws because it is unavailable or the page is out of scope means the same: do not retry that call. Other tool errors (a wrong slug, an unknown chunkId) may be corrected once.

## When done
Stop calling tools and briefly state what you fixed, or that nothing could be safely fixed.`;
}

/** 兼容既有调用方：常量保留 contradiction 的完整通用写提示。 */
export const FIX_AGENTIC_SYSTEM_PROMPT = buildFixAgenticSystemPrompt(true);

/**
 * `writableSlugs`：scoped Fix 的写白名单。事前告知模型边界，省掉「试着写 → 被拒 → 换个工具
 * 再试」的白烧步数；清单为空（无 remediation context 的全量 Fix 不收窄写侧）时整节不输出。
 * 注入量由本次 worklist 决定（逐条处置通常 1–3 个 slug），不随 vault 规模增长。
 */
export function buildFixAgenticUserPrompt(
  reportLines: { slug: string; lines: string[] }[],
  roster: { slug: string; title: string }[],
  ctx: PromptContext,
  writableSlugs: string[] = [],
): string {
  const languageDirective = `${renderLanguageDirective(ctx.language)}\n\n`;
  const subjectSection = ctx.subject
    ? `## Active subject (workspace)\n- **Name**: ${ctx.subject.name}\n- **Slug**: \`${ctx.subject.slug}\`\n\n`
    : '';
  const report =
    reportLines.length > 0
      ? reportLines.map((p) => `### \`${p.slug}\`\n${p.lines.map((l) => `- ${l}`).join('\n')}`).join('\n\n')
      : '(no issues)';
  const rosterSection =
    roster.length > 0
      ? roster.map((p) => `- [[${p.title}]] (slug: \`${p.slug}\`)`).join('\n')
      : '(no other pages in this subject)';
  const writableSection = writableSlugs.length > 0
    ? `\n\n## Writable pages (edits to any other page WILL be refused)
${writableSlugs.map((slug) => `- \`${slug}\``).join('\n')}`
    : '';
  return `${languageDirective}${subjectSection}Below is the wiki's outstanding health report, grouped by page. Inspect each affected page with your tools and repair its issues conservatively (relink/unwrap broken links, add missing cross-references, reconcile contradictions). When you cannot fix something safely, leave it.

## Health report (${reportLines.length} page(s) with issues)
${report}

## Page roster (the ONLY valid wikilink targets in this subject)
${rosterSection}${writableSection}`;
}
