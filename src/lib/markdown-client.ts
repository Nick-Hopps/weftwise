'use client';

import React, { createElement } from 'react';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import remarkMath from 'remark-math';
import rehypeReact from 'rehype-react';
import rehypeKatex from 'rehype-katex';
import * as prod from 'react/jsx-runtime';
import type { Root as MdastRoot, Text as MdastText, Node as MdastNode, Parent as MdastParent } from 'mdast';
import type { Code as MdastCode, Blockquote as MdastBlockquote } from 'mdast';
import type { Plugin } from 'unified';
import WikiLinkComponent from '@/components/wiki/wiki-link';
import MermaidDiagram from '@/components/wiki/mermaid-diagram';
import { CalloutIcon } from '@/components/wiki/callout-icon';
import { QuizBlock, type QuizInteractiveContext } from '@/components/wiki/quiz-block';
import { remarkArticleHeadings } from '@/lib/article-toc';

// ---------------------------------------------------------------------------
// Types for custom wikiLink AST node
// ---------------------------------------------------------------------------

interface WikiLinkNode {
  type: 'wikiLink';
  target: string;
  targetSubjectSlug: string | null;
  alias: string | null;
  /**
   * 显示内容。**不用 `data.hChildren`**：别名里可能含公式 / 粗体 / 行内代码，
   * 这些已经是 mdast 节点，写死成纯文本就等于把它们降级成源码字面。
   * `mdast-util-to-hast` 对未知节点走 `state.all()` 递归转换 children，
   * 再由 `applyData` 用 `hName` 改标签、合并 `hProperties`。
   */
  children: MdastNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, string>;
  };
}

import { normalizeSlug, SUBJECT_SLUG_RE } from '@/lib/slug';
import { fnv1a } from '@/lib/stable-hash';

// ---------------------------------------------------------------------------
// remarkWikiLinks plugin
// ---------------------------------------------------------------------------
// Scans each parent's child sequence and replaces `[[...]]` spans with WikiLinkNode
// nodes. The scan spans sibling nodes: an alias may contain inline constructs that
// earlier plugins (remark-math in particular) have already split into their own
// nodes, leaving `[[` and `]]` in different Text nodes.
//
// Mirror of src/server/wiki/wikilinks.ts. Recognises:
//   [[Page]]                        — same subject as the page being rendered
//   [[Page|Alias]]                  — same subject, with display alias
//   [[Page#Section]]                — same subject, with section anchor
//   [[other-subject:Page]]          — cross-subject link
//   [[other-subject:Page|Alias]]    — cross-subject with alias
// The `subject:` prefix only activates when the prefix matches a kebab-case
// slug; otherwise the entire token is treated as a page title.

type SlugResolver = (title: string) => string | undefined;

interface ParsedWikiLinkInner {
  targetSubjectSlug: string | null;
  pagePart: string;
  rawTitle: string;
  alias: string | null;
}

function parseWikiLinkInner(inner: string): ParsedWikiLinkInner {
  const pipeIdx = inner.indexOf('|');
  const beforeAlias = pipeIdx === -1 ? inner : inner.slice(0, pipeIdx);
  const aliasRaw =
    pipeIdx === -1 ? null : inner.slice(pipeIdx + 1).trim() || null;

  let targetSubjectSlug: string | null = null;
  let body = beforeAlias;
  const colonIdx = beforeAlias.indexOf(':');
  if (colonIdx > 0) {
    const candidate = beforeAlias.slice(0, colonIdx).trim();
    if (SUBJECT_SLUG_RE.test(candidate)) {
      targetSubjectSlug = candidate;
      body = beforeAlias.slice(colonIdx + 1);
    }
  }

  const hashIdx = body.indexOf('#');
  const pagePart = hashIdx === -1 ? body : body.slice(0, hashIdx);
  const rawTitle = pagePart.trim();

  return { targetSubjectSlug, pagePart, rawTitle, alias: aliasRaw };
}

function buildWikiLinkHref(target: string, subjectSlug: string | null): string {
  return subjectSlug
    ? `/wiki/${target}?s=${subjectSlug}`
    : `/wiki/${target}`;
}

/**
 * Create a remarkWikiLinks plugin that optionally resolves page titles
 * to slugs via a provided resolver function.
 */
function createRemarkWikiLinks(resolver?: SlugResolver): Plugin<[], MdastRoot> {
  return function () {
    return function transformer(tree: MdastRoot) {
      visitMdast(tree, resolver);
    };
  };
}

function visitMdast(node: MdastNode, resolver?: SlugResolver): void {
  if (!isParent(node)) return;
  // 先把非 text 子节点各自处理干净，本层再做跨兄弟扫描：中间节点被收进链接的
  // children 时已是最终形态，不必也不该二次进入。
  for (const child of node.children) {
    if (child.type !== 'text') visitMdast(child, resolver);
  }
  (node as MdastParent).children = linkifySiblings(
    node.children as MdastNode[],
    resolver,
  ) as MdastParent['children'];
}

function isParent(node: MdastNode): node is MdastParent {
  return 'children' in node && Array.isArray((node as MdastParent).children);
}

/**
 * token 内出现裸方括号 → 提取侧不认这条链接，渲染侧也不许认。
 *
 * 服务端 `server/wiki/wikilinks.ts` 的 `\[\[([^\[\]]+?)\]\]` 拒绝 token 内**任何**
 * `[` 或 `]`，而链接图（lint 的 broken-link、backlinks）只按提取侧建。渲染侧一旦更宽松，
 * 就会在页面上造出图里根本不存在的链接：`[[a]b]]` 会成为一条指向 `/wiki/ab` 的可点链接，
 * 目标不存在也永远不会被健康检查发现。
 */
const BRACKET_RE = /[[\]]/;

/**
 * 别名里不能出现的节点类型：它们的源码必然带方括号，提取侧因此一条都不认。
 * `link` / `linkReference` 还会渲染成非法的嵌套 `<a>`（SSR 出的 HTML 被浏览器
 * 自动闭合，与 React 虚拟 DOM 不一致 → hydration mismatch）。
 */
const ALIAS_FORBIDDEN_TYPES = new Set([
  'link',
  'linkReference',
  'image',
  'imageReference',
  'footnoteReference',
]);

/**
 * 别名节点是否可以进链接。判据对齐提取侧的正则：裸方括号一律拒绝，**行内代码除外**
 * —— 提取侧先 mask 掉 `` `…` `` 再匹配，那里的方括号它根本看不见，拒绝反而制造反向漂移。
 * 拿不准一律判不安全：少成一条链接只是原文照显，多成一条则是凭空捏造链接图外的目标。
 */
function isSafeAliasNode(node: MdastNode): boolean {
  if (ALIAS_FORBIDDEN_TYPES.has(node.type)) return false;
  if (node.type === 'inlineCode' || node.type === 'code') return true;
  const value = (node as MdastText).value;
  if (typeof value === 'string') return !BRACKET_RE.test(value);
  if (isParent(node)) return node.children.every(isSafeAliasNode);
  return true;
}

/** 一条 wikilink 消费到哪里为止。 */
interface BuiltWikiLink {
  node: MdastNode;
  /** 消费结束时所在的兄弟下标 */
  endIndex: number;
  /** 结束节点里 `]]` 之后尚未处理的尾巴 */
  rest: string;
}

/**
 * 在**同一 parent 的兄弟序列**上扫描 wikilink。
 *
 * 为什么要跨节点：remark-math 刻意排在本插件之前（好让公式内部的 `[[` 碰不到扫描器），
 * 于是别名里一旦出现 `$…$` / `**…**` / `` `…` ``，`[[` 与 `]]` 就落进两个不同的 text
 * 节点。只看单个 text 节点的扫描器会整条漏掉，token 连同 `|` 字面漏进正文
 * （实例：`linear-algebra-overview.md:15`）。见
 * `docs/specs/2026-09-12-wikilink-alias-inline-nodes.md`。
 */
function linkifySiblings(children: MdastNode[], resolver?: SlugResolver): MdastNode[] {
  const out: MdastNode[] = [];
  const pushText = (value: string): void => {
    if (value) out.push({ type: 'text', value } as MdastText);
  };

  let index = 0;
  /** 当前 text 节点里尚未处理的尾巴；null 表示该取节点自身的 value */
  let rest: string | null = null;

  while (index < children.length) {
    const child = children[index];
    if (child.type !== 'text') {
      // 走到这里时 `rest` 必然是 null，不必（也不该）在此清它：`buildWikiLink` 返回的
      // `endIndex` 只会指向 text 节点——单节点路径是 `index` 自身，跨节点路径是那个
      // 找到 `]]` 的 text 兄弟——所以 `rest !== null` 时当前节点一定是 text。
      // 这个不变量由 `buildWikiLink` 的返回值约定保证；若将来它被破坏，这里**宁可
      // 让尾巴串进下一个 text 节点也不要静默 `rest = null`**：丢字比串字更难排查。
      out.push(child);
      index += 1;
      continue;
    }

    // 显式标注不可省：`rest` 在循环里被赋成 `buildWikiLink(value, …)` 的结果，
    // 推断链绕回 `value` 自身，TS 会判 TS7022（隐式 any）。
    const value: string = rest ?? (child as MdastText).value;
    const openIdx = value.indexOf('[[');
    if (openIdx === -1) {
      pushText(value);
      rest = null;
      index += 1;
      continue;
    }

    const built = buildWikiLink(value, openIdx, children, index, resolver);
    if (!built) {
      // 不成链就原样留着：吐到 `[[` 为止，再从其后继续扫同一节点。
      // 刻意不吞——未闭合 / target 被切碎 / target 解析为空都是用户写的字，
      // 让它可见远比静默消失好排查。
      pushText(value.slice(0, openIdx + 2));
      rest = value.slice(openIdx + 2);
      continue;
    }

    pushText(value.slice(0, openIdx));
    out.push(built.node);
    index = built.endIndex;
    rest = built.rest;
  }

  return out;
}

/**
 * 从 `value` 的 `openIdx`（一个 `[[`）起尝试建链，失败返回 null。
 *
 * 两条路径：`]]` 与 `[[` 同节点时走原来的单节点逻辑；跨节点时要求
 * **target 段（`|` 之前）完整落在起始节点内**——target 自己都被切碎了
 * （如 `[[**page**|x]]`）说明这不是一条链接，不为畸形写法造语义。
 */
function buildWikiLink(
  value: string,
  openIdx: number,
  children: MdastNode[],
  index: number,
  resolver?: SlugResolver,
): BuiltWikiLink | null {
  const afterOpen = value.slice(openIdx + 2);

  const closeIdx = afterOpen.indexOf(']]');
  if (closeIdx !== -1) {
    const inner = afterOpen.slice(0, closeIdx);
    if (BRACKET_RE.test(inner)) return null;
    const node = createWikiLinkNode(parseWikiLinkInner(inner), resolver, null);
    if (!node) return null;
    return { node, endIndex: index, rest: afterOpen.slice(closeIdx + 2) };
  }

  const pipeIdx = afterOpen.indexOf('|');
  if (pipeIdx === -1) return null;
  const targetPart = afterOpen.slice(0, pipeIdx);
  if (BRACKET_RE.test(targetPart)) return null;

  const aliasNodes: MdastNode[] = [];
  const aliasHead = afterOpen.slice(pipeIdx + 1);
  if (BRACKET_RE.test(aliasHead)) return null;
  if (aliasHead) aliasNodes.push({ type: 'text', value: aliasHead } as MdastText);

  for (let cursor = index + 1; cursor < children.length; cursor += 1) {
    const sibling = children[cursor];
    if (sibling.type !== 'text') {
      if (!isSafeAliasNode(sibling)) return null;
      aliasNodes.push(sibling);
      continue;
    }

    const siblingValue = (sibling as MdastText).value;
    const siblingClose = siblingValue.indexOf(']]');
    if (siblingClose === -1) {
      if (BRACKET_RE.test(siblingValue)) return null;
      aliasNodes.push(sibling);
      continue;
    }

    const aliasTail = siblingValue.slice(0, siblingClose);
    if (BRACKET_RE.test(aliasTail)) return null;
    if (aliasTail) aliasNodes.push({ type: 'text', value: aliasTail } as MdastText);

    const node = createWikiLinkNode(parseWikiLinkInner(targetPart), resolver, aliasNodes);
    if (!node) return null;
    return { node, endIndex: cursor, rest: siblingValue.slice(siblingClose + 2) };
  }

  // 兄弟序列走完也没等到 `]]`：未闭合，或 `]]` 在另一个块里。
  return null;
}

/**
 * `aliasNodes` 为 null 时走单节点路径（显示文本是纯文本，与改动前逐字节一致）；
 * 非 null 时是跨节点收集到的行内节点，原样搬进链接 children，公式/粗体/行内代码
 * 因此仍由各自的插件渲染。
 */
function createWikiLinkNode(
  parsed: ParsedWikiLinkInner,
  resolver: SlugResolver | undefined,
  aliasNodes: MdastNode[] | null,
): MdastNode | null {
  const { targetSubjectSlug, pagePart, rawTitle, alias } = parsed;
  const target = resolver?.(rawTitle) ?? normalizeSlug(rawTitle);
  if (!target) return null;

  const hProperties: Record<string, string> = {
    href: buildWikiLinkHref(target, targetSubjectSlug),
    'data-wiki-link': target,
  };
  if (targetSubjectSlug) {
    hProperties['data-wiki-subject'] = targetSubjectSlug;
  }

  const fallbackText = alias ?? (pagePart.trim() || target);
  const wikiLinkNode: WikiLinkNode = {
    type: 'wikiLink',
    target,
    targetSubjectSlug,
    alias,
    children:
      aliasNodes && aliasNodes.length > 0
        ? aliasNodes
        : [{ type: 'text', value: fallbackText } as MdastText],
    data: { hName: 'a', hProperties },
  };
  return wikiLinkNode as unknown as MdastNode;
}

// ---------------------------------------------------------------------------
// remarkCallouts plugin
// ---------------------------------------------------------------------------
// 把首段首行匹配 `[!type]` 的 blockquote 重标为 <div data-callout=type>，
// 并剥离 `[!type]` 标记及旧版标题开头的已知 emoji。
// 仅改 hast 提示（hName/hProperties），不改 mdast 结构，故 wikilink/math 子节点照常处理。

const CALLOUT_RE = /^\[!([\w-]+)\]\s*/;
const LEGACY_CALLOUT_ICON_RE = /^(?:\u{1F4A1}|\u{1F4DD}|\u{2753}|\u{1F517}|\u{26A0}\u{FE0F}?|\u{1F4CA}|\u{1F4C8}|\u{1F4C9}|\u{1F9E9}|\u{1F9E0})\s*/u;

function createRemarkCallouts(): Plugin<[], MdastRoot> {
  return function () {
    return function transformer(tree: MdastRoot) {
      visitCallouts(tree);
    };
  };
}

function visitCallouts(node: MdastNode): void {
  if (!isParent(node)) return;
  for (const child of node.children) {
    if (child.type === 'blockquote') {
      tagCalloutBlockquote(child as MdastParent);
    }
    visitCallouts(child);
  }
}

function tagCalloutBlockquote(bq: MdastParent): void {
  const firstPara = bq.children[0];
  if (!firstPara || firstPara.type !== 'paragraph' || !isParent(firstPara)) return;
  const firstText = firstPara.children[0];
  if (!firstText || firstText.type !== 'text') return;
  const value = (firstText as MdastText).value;
  const m = CALLOUT_RE.exec(value);
  if (!m) return;

  const type = m[1].toLowerCase();
  (firstText as MdastText).value = value.slice(m[0].length).replace(LEGACY_CALLOUT_ICON_RE, '');
  const node = bq as MdastNode & { data?: Record<string, unknown> };
  node.data = {
    ...node.data,
    hName: 'div',
    hProperties: {
      className: ['callout', `callout-${type}`],
      'data-callout': type,
    },
  };
}

// ---------------------------------------------------------------------------
// remarkMermaid plugin
// ---------------------------------------------------------------------------
// 把 lang==='mermaid' 的 code 节点重标为自定义元素 <mermaiddiagram code="...">，
// 由 rehype-react 映射到 MermaidDiagram 组件（client 端 useEffect 渲染 SVG）。

function createRemarkMermaid(): Plugin<[], MdastRoot> {
  return function () {
    return function transformer(tree: MdastRoot) {
      visitMermaid(tree);
    };
  };
}

function visitMermaid(node: MdastNode): void {
  if (!isParent(node)) return;
  for (const child of node.children) {
    if (child.type === 'code' && (child as MdastCode).lang === 'mermaid') {
      const codeNode = child as MdastNode & { data?: Record<string, unknown> };
      codeNode.data = {
        ...codeNode.data,
        hName: 'mermaiddiagram',
        hProperties: { code: (child as MdastCode).value },
        hChildren: [],
      };
    }
    visitMermaid(child);
  }
}

// ---------------------------------------------------------------------------
// remarkSelectionBlocks plugin
// ---------------------------------------------------------------------------

type MdastNodeWithData = MdastNode & {
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
    [key: string]: unknown;
  };
};

/** 把顶层 mdast block 的 UTF-16 offset 透传到 DOM，供 Range 形成可信块级锚点。 */
function createRemarkSelectionBlocks(): Plugin<[], MdastRoot> {
  return function () {
    return function transformer(tree: MdastRoot) {
      for (const child of tree.children) {
        if (child.type === 'yaml') continue;
        const start = child.position?.start.offset;
        const end = child.position?.end.offset;
        if (start === undefined || end === undefined || end <= start) continue;
        const node = child as MdastNodeWithData;
        node.data = {
          ...node.data,
          hProperties: {
            ...(node.data?.hProperties ?? {}),
            'data-md-block-start': String(start),
            'data-md-block-end': String(end),
          },
        };
      }
    };
  };
}

// ---------------------------------------------------------------------------
// remarkQuiz plugin
// ---------------------------------------------------------------------------
// 把 `[!quiz]` callout 按**第一个** thematicBreak 切成问题段 / 答案段，答案段包进
// `data-quiz-answer` 容器（渲染时折叠，不剧透），并给 callout 打上 `data-quiz-id`。
//
// 为什么用 `---` 而不是 `<details>`：`allowDangerousHtml: false`，raw HTML 根本不渲染。
// 为什么用 `---` 而不是「答案：」：thematicBreak 是**语言无关**的，不会随 wikiLanguage 漂移。
//
// 顺序约束：必须排在 `createRemarkCallouts()`（复用它打好的 `data-callout` 标记，不重复
// 解析 `[!type]`）**和** `createRemarkSelectionBlocks()` 之后。后者依赖解析期的
// `node.position` 计算 offset，而本插件会插入没有 position 的包装节点——它只重构
// blockquote **内部**、不影响顶层块 offset，但排最后是零成本的保险。

function createRemarkQuiz(): Plugin<[], MdastRoot> {
  return function () {
    return function transformer(tree: MdastRoot) {
      visitQuizzes(tree);
    };
  };
}

function visitQuizzes(node: MdastNode): void {
  if (!isParent(node)) return;
  for (const child of node.children) {
    if (isQuizCallout(child)) splitQuizCallout(child as MdastParent & MdastNodeWithData);
    visitQuizzes(child);
  }
}

function isQuizCallout(node: MdastNode): boolean {
  const data = (node as MdastNodeWithData).data;
  return data?.hProperties?.['data-callout'] === 'quiz';
}

function splitQuizCallout(bq: MdastParent & MdastNodeWithData): void {
  const breakIndex = bq.children.findIndex((c) => c.type === 'thematicBreak');

  // 无分隔符 = 存量页形态：不切分，但仍然给它 quiz 身份（自评交互照样需要）。
  const question = breakIndex === -1 ? bq.children : bq.children.slice(0, breakIndex);
  const answer = breakIndex === -1 ? [] : bq.children.slice(breakIndex + 1);

  // hash 只取**问题段**：证据是关于「这道题」的，enricher 重跑时润色答案措辞
  // 不应该让「他答对过」这件事失效。
  bq.data = {
    ...bq.data,
    hProperties: {
      ...(bq.data?.hProperties ?? {}),
      'data-quiz-id': fnv1a(collectPlainText(question)),
    },
  };

  if (answer.length === 0) return;

  // 包装节点借用 blockquote 的形状（可容纳块级子节点），由 hName 改渲染成 div。
  const wrapper: MdastBlockquote & MdastNodeWithData = {
    type: 'blockquote',
    children: answer as MdastBlockquote['children'],
    data: { hName: 'div', hProperties: { 'data-quiz-answer': '' } },
  };

  bq.children = [...question, wrapper];
}

/**
 * 收集子树里的可见文本，**剔除全部空白**——enricher 重跑时换行位置常有变化，
 * 而重排版不该让「他答对过」这件事失效。不能只折叠空白：CJK 的软换行不含空格，
 * 折叠成单空格反而会让重排版前后的哈希不同。
 */
function collectPlainText(nodes: readonly MdastNode[]): string {
  const parts: string[] = [];
  const walk = (node: MdastNode): void => {
    // wikilink 的显示文本**不计入**。`data-quiz-id` 是存量 `page_evidence` 的归档键，
    // 把链接文本纳进来会让所有含链接的题目换个身份，用户答对过的记录集体失配。
    // 改动前 wikiLink 节点没有 children、天然收不到；现在它有了，必须显式挡住。
    if (node.type === 'wikiLink') return;
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') {
      parts.push((node as MdastText).value);
      return;
    }
    if (isParent(node)) node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return parts.join('').replace(/\s+/g, '');
}

// ---------------------------------------------------------------------------
// Production JSX runtime options for rehype-react
// ---------------------------------------------------------------------------

const prodRuntime = prod as unknown as {
  jsx: (type: unknown, props: unknown, key?: string) => React.ReactElement;
  jsxs: (type: unknown, props: unknown, key?: string) => React.ReactElement;
  Fragment: unknown;
};

// ---------------------------------------------------------------------------
// normalizeMathDelimiters
// ---------------------------------------------------------------------------

/**
 * 把 LaTeX 原生定界符 `\[…\]` / `\(…\)` 归一成 remark-math 唯一认得的 `$$…$$` / `$…$`。
 *
 * - 为什么在源码字符串层做：Markdown 会把 `\[` 当转义解析成 `[`，到 mdast 阶段反斜杠已丢失。
 * - 为什么单趟扫描而非正则替换：替换产生的 `$$…$$` 不得再被行内扫描二次改写
 *   （`\[ a \(b\) c \]` 否则会变成 `$$ a $b$ c $$` 触发 KaTeX 报错）；同时避免正则回溯的
 *   二次方开销。
 * - 保护区原样拷贝：围栏 / 行内代码、已有 `$…$` / `$$…$$`（内部 `\\[1em]` 是换行加间距，
 *   `\(` 是转义括号）、`\\` 转义对。
 * - `\[…\]` 独占成行才输出块级 `$$` 段；嵌在行内输出行内 `$$…$$`，否则会撕裂列表 / 引用 /
 *   表格 / 标题的容器块。
 * - 未闭合的定界符：其后内容原样保留（流式半截内容不能被撕坏）。
 *
 * **不得**与 `selectionBlocks` 同用——它改变字符串长度，会让透传到 DOM 的块级 offset 与
 * 服务端切片的原始正文错位；`renderMarkdown` 已按此约束门控。
 */
export function normalizeMathDelimiters(source: string): string {
  const n = source.length;
  let out = '';
  let i = 0;

  /** 从 from 起找 needle，且要求其前一字符不是 `\`；找不到返回 -1。 */
  const findUnescaped = (needle: string, from: number): number => {
    let k = source.indexOf(needle, from);
    while (k !== -1 && k > 0 && source[k - 1] === '\\') k = source.indexOf(needle, k + 1);
    return k;
  };
  const isBlankTo = (from: number, to: number) => /^[ \t]*$/.test(source.slice(from, to));
  const lineStart = (pos: number) => source.lastIndexOf('\n', pos - 1) + 1;
  const lineEnd = (pos: number) => { const e = source.indexOf('\n', pos); return e === -1 ? n : e; };

  while (i < n) {
    const ch = source[i];
    const two = source.slice(i, i + 2);

    // 围栏代码块：拷到闭合围栏行末，未闭合则拷到结尾。
    if ((two === '``' || two === '~~') && source[i + 2] === ch && i === lineStart(i)) {
      const fence = ch.repeat(3);
      const close = source.indexOf('\n' + fence, i + 3);
      const stop = close === -1 ? n : lineEnd(close + 1);
      out += source.slice(i, stop); i = stop; continue;
    }
    // 行内代码：同一行内闭合才算；否则反引号是字面。
    if (ch === '`') {
      const close = source.indexOf('`', i + 1);
      const stop = close !== -1 && close < lineEnd(i) ? close + 1 : i + 1;
      out += source.slice(i, stop); i = stop; continue;
    }
    // 已有公式：$$…$$ 跨行；$…$ 同行闭合。
    if (two === '$$') {
      const close = source.indexOf('$$', i + 2);
      const stop = close === -1 ? n : close + 2;
      out += source.slice(i, stop); i = stop; continue;
    }
    if (ch === '$') {
      const close = source.indexOf('$', i + 1);
      const stop = close !== -1 && close < lineEnd(i) ? close + 1 : i + 1;
      out += source.slice(i, stop); i = stop; continue;
    }
    // `\\` 转义对（含 LaTeX 换行 `\\[1em]`）：整对拷贝，不让下一个字符参与定界符判断。
    if (two === '\\\\') { out += two; i += 2; continue; }

    if (two === '\\[' || two === '\\(') {
      const isDisplay = two === '\\[';
      const closeNeedle = isDisplay ? '\\]' : '\\)';
      const close = findUnescaped(closeNeedle, i + 2);
      if (close === -1) { out += source.slice(i); break; }
      const body = source.slice(i + 2, close).trim();
      const after = close + 2;
      if (isDisplay && isBlankTo(lineStart(i), i) && isBlankTo(after, lineEnd(after))) {
        out += `$$\n${body}\n$$`;
      } else {
        out += isDisplay ? `$$${body}$$` : `$${body}$`;
      }
      i = after; continue;
    }

    out += ch; i += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// renderMarkdown
// ---------------------------------------------------------------------------

export interface RenderOptions {
  math?: boolean;
  headingAnchors?: boolean;
  selectionBlocks?: boolean;
  /**
   * 正文交互块的能力上下文。**只有 Wiki 阅读页会传**——`renderMarkdown` 另外五个
   * 消费方（Chat / 编辑器预览 / Source 查看器 / URL 阅读模式 / Sources 分栏）
   * 要么没有页面身份，要么语境是编辑，都不该发证据（决策 9）。
   *
   * 不传时 quiz 照样切分、答案照样折叠，只是没有判分按钮——不是运行时判空，
   * 是 `<QuizBlock>` 根本拿不到 `pageSlug`。
   */
  interactive?: QuizInteractiveContext;
}

/**
 * Render a markdown string (potentially with Obsidian-style YAML frontmatter
 * and [[wikilinks]]) into a React element.
 *
 * This is a synchronous, client-side pipeline — no code highlighting (avoids
 * the async rehype-pretty-code) but handles all core markdown constructs plus
 * wikilinks correctly.
 */
export function renderMarkdown(
  content: string,
  titleSlugMap?: Record<string, string>,
  options?: RenderOptions,
): React.ReactElement {
  const interactive = options?.interactive;
  const enableMath = options?.math ?? false;
  const resolver: SlugResolver | undefined = titleSlugMap
    ? (title: string) => titleSlugMap[title] ?? titleSlugMap[title.toLowerCase()]
    : undefined;

  // mdast 阶段：remark-math（可选）必须先于 wikilink 扫描，
  // 这样 $…$ 先被切成 math 节点，wikilink 扫描器（只处理 [[…]] 文本）碰不到公式内部。
  let remark = unified().use(remarkParse).use(remarkFrontmatter, ['yaml']).use(remarkGfm);
  if (enableMath) remark = remark.use(remarkMath);
  if (options?.headingAnchors) remark = remark.use(remarkArticleHeadings);
  remark = remark.use(createRemarkCallouts()).use(createRemarkMermaid()).use(createRemarkWikiLinks(resolver));
  if (options?.selectionBlocks) remark = remark.use(createRemarkSelectionBlocks());
  // 必须排在 selectionBlocks 之后：本插件会插入没有 position 的包装节点（决策 6）。
  remark = remark.use(createRemarkQuiz());

  // 桥接到 hast 后进入 rehype 阶段：rehype-katex（可选）渲染 math 节点；
  // throwOnError:false 保证非法 LaTeX 不会让同步 processSync 抛错、整页崩溃。
  let rehype = remark.use(remarkRehype, { allowDangerousHtml: false });
  if (enableMath) rehype = rehype.use(rehypeKatex, { throwOnError: false });

  // LLM 产出常带 \[…\] / \(…\)，remark-math 不认；开启 math 时归一。selectionBlocks 依赖
  // 原文 offset，归一会改变字符串长度，两者互斥（见 normalizeMathDelimiters）。
  const source = enableMath && !options?.selectionBlocks ? normalizeMathDelimiters(content) : content;

  const file = rehype
    .use(rehypeReact, {
      Fragment: prodRuntime.Fragment,
      jsx: prodRuntime.jsx,
      jsxs: prodRuntime.jsxs,
      elementAttributeNameCase: 'react',
      stylePropertyNameCase: 'dom',
      components: {
        // Map anchor tags that carry data-wiki-link to the WikiLink component
        a: function WikiLinkAnchorRenderer(
          props: React.ComponentPropsWithoutRef<'a'>
        ) {
          const wikiSlug = props['data-wiki-link' as keyof typeof props] as
            | string
            | undefined;
          if (wikiSlug) {
            const wikiSubject =
              (props['data-wiki-subject' as keyof typeof props] as
                | string
                | undefined) ?? null;
            return createElement(
              WikiLinkComponent,
              {
                href: buildWikiLinkHref(wikiSlug, wikiSubject),
                slug: wikiSlug,
                subjectSlug: wikiSubject ?? undefined,
              },
              props.children,
            );
          }
          // Regular external / internal link
          return createElement('a', props);
        },
        mermaiddiagram: function MermaidRenderer(props: { code?: string }) {
          return createElement(MermaidDiagram, { code: props.code ?? '' });
        },
        div: function CalloutRenderer(props: React.ComponentPropsWithoutRef<'div'>) {
          const calloutType = props['data-callout' as keyof typeof props];
          if (typeof calloutType !== 'string') return createElement('div', props);
          const quizId = props['data-quiz-id' as keyof typeof props];
          if (calloutType === 'quiz' && typeof quizId === 'string') {
            // 能力只从这里流入：`interactive` 是 renderMarkdown 的入参，
            // QuizBlock 自己既不知道也无从推断当前是阅读页还是编辑器预览。
            return createElement(QuizBlock, { ...props, quizId, interactive }, props.children);
          }
          return createElement(
            'div',
            props,
            createElement(CalloutIcon, { type: calloutType }),
            props.children,
          );
        },
      },
    })
    .processSync(source);

  return file.result as React.ReactElement;
}
