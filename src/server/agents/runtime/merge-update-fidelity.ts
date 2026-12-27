import type { Root, RootContent } from 'mdast';
import { createArticleParser } from '@/lib/article-toc';
import { checkRewriteFidelity, FIDELITY_PROFILES } from '@/server/wiki/rewrite-fidelity';
import { parseFrontmatter } from '@/server/wiki/frontmatter';
import type { AgentRunResult } from './agent-loop';
import { restoreAssetImages } from './asset-image-guard';

/**
 * ingest 增量合并（更新已有页）保真护栏。
 * writer 产出违规（相对现有正文丢链接/丢标题/塌缩太多）→ 把 violations 拼进输入重写一次
 * → 仍违规 → 保守回落：不整页覆盖，保留现有正文 + 在文末追加新材料段（确定性拼接，零 token）。
 * 与 supplement-page.ts 的「重写一次→回落」模式同构，但回落语义不同：supplement 回落到原文
 * （因新增材料价值归 enricher 兜底），merge-update 回落必须保住 writer 这次抓到的新材料
 * （否则源材料就白读了），故拼接而非纯回落原文。
 * 原文与已组装的 writer 稿都包含页头，保守拼接只追加正文。
 */
export async function reconcileMergeUpdateFidelity(opts: {
  existingContent: string;
  first: AgentRunResult;
  rerun: (extra: Record<string, unknown>) => Promise<AgentRunResult>;
  emit: (type: string, message: string, data?: Record<string, unknown>) => void;
  slug?: string;
}): Promise<AgentRunResult> {
  const { existingContent, rerun, emit, slug } = opts;
  // 在长度检查之前还原，避免仅因长图注被折成路径而触发付费重写。
  const repair = (result: AgentRunResult) => restoreAssetImages({
    result, baseline: existingContent, mode: 'repair-only', emit, slug,
  });

  const first = repair(opts.first);
  const firstContent = contentOf(first);
  const firstCheck = checkRewriteFidelity(existingContent, firstContent, FIDELITY_PROFILES['merge-update']);
  if (firstCheck.ok) return first;

  const draft = await rerun({ fidelityViolations: firstCheck.violations });
  const second = repair(draft);
  const secondContent = contentOf(second);
  const secondCheck = checkRewriteFidelity(existingContent, secondContent, FIDELITY_PROFILES['merge-update']);
  if (secondCheck.ok) return second;

  // 保守回落：保留现有正文逐字不动，在文末追加整段重写后草稿（宁可格式糙也不丢事实；
  // 语义级合并质量交给了上面那一次重写机会）。writer v7 起产物是组装后的完整文件
  //（含 frontmatter），拼接前剥掉草稿的 frontmatter，否则第二段 YAML 文本泄入正文。
  const body = (text: string) => text.startsWith('---') ? parseFrontmatter(text).body : text;
  const addition = body(secondContent);
  const secondBody = (second === draft ? addition : omitRepairedImages(body(contentOf(draft)), addition))
    .replace(/^(?:[ \t]*(?:\r\n?|\n))+/, '').trimEnd();
  const fallbackContent = secondBody ? `${existingContent.trimEnd()}\n\n---\n\n${secondBody}` : existingContent;
  emit('ingest:warn', `Merge-update fidelity check failed for "${slug ?? '?'}" after retry — appending new draft instead of overwriting`, {
    slug: slug ?? null,
    violations: secondCheck.violations,
  });
  return {
    ...second,
    output: withContent(second.output, fallbackContent),
  };
}

/** repair-only 只原位替换独立残行。旧稿已有这些图，追加时去重，但不能丢掉段首的容器标记。 */
function omitRepairedImages(draft: string, repaired: string): string {
  // 与 Markdown 的行号对齐。只移除重复行，保留各行原来的 CR、LF 或 CRLF。
  const newline = /\r\n?|\n/g;
  const original = draft.split(newline);
  const lines = repaired.split(newline);
  const endings = repaired.match(newline) ?? [];
  const omit = new Set(lines.flatMap((line, i) => line === original[i] ? [] : [i]));
  const visit = (node: Root | RootContent) => {
    // 先处理内部段落。还有内容的列表项即使首段整段去重，也不能丢失编号。
    if ('children' in node) node.children.forEach(visit);
    if ((node.type !== 'paragraph' && node.type !== 'listItem') || !node.position) return;
    const i = node.position.start.line - 1;
    if (!omit.has(i)) return;
    const child = node.children[0];
    const first = (child?.type === 'paragraph' ? child.children[0] : child)?.position?.start;
    if (!first) return;
    const prefix = lines[i].slice(0, first.column - 1);
    let next = i + 1;
    while (next < node.position.end.line && (omit.has(next) || /^[ \t>]*$/.test(lines[next]))) next++;
    if (next >= node.position.end.line) return;
    for (let j = i + 1; j < next; j++) omit.add(j);
    omit.delete(i);
    if (node.type === 'paragraph') {
      // 惰性续行可能完全没有 >，也可能已有多层引用。用原段首前缀替换续行缩进和引用符。
      lines[i] = prefix + lines[next].replace(/^[ \t>]+/, '');
      omit.add(next);
    } else {
      // 下面可能是嵌套列表、引用或代码，保留各自的缩进。
      lines[i] = prefix.trimEnd();
    }
  };
  visit(createArticleParser(true).parse(repaired));
  return lines.map((line, i) => omit.has(i) ? '' : line + (endings[i] ?? '')).join('');
}

function contentOf(r: AgentRunResult): string {
  const c = (r.output as { content?: unknown } | undefined)?.content;
  return typeof c === 'string' ? c : '';
}

function withContent(output: unknown, content: string): unknown {
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    return { ...(output as Record<string, unknown>), content };
  }
  return { content };
}
