import type { Definition, FootnoteDefinition, Root, RootContent } from 'mdast';

/** 阅读页只渲染表头范围内的单元格、从正文能到达的首份脚注。保留节点原位置供摘录和图片定位。 */
export function markdownVisibility(tree: Root, markdown: string) {
  const hidden = new Set<Root | RootContent>();
  const definitions = new Map<string, Definition>();
  if (!markdown.includes(']:') && !markdown.includes('|')) return { hidden, definitions };

  const footnotes = new Map<string, { node: FootnoteDefinition; refs: Set<string> }>();
  const referenced = new Set<string>();
  const index = (node: Root | RootContent, refs: Set<string>) => {
    // 引用式链接的定义在全文有效，即使定义在未展示的脚注中。
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if (node.type === 'footnoteDefinition') {
      hidden.add(node);
      refs = new Set();
      if (!footnotes.has(node.identifier)) footnotes.set(node.identifier, { node, refs });
    }
    if (node.type === 'footnoteReference') refs.add(node.identifier);
    if (node.type === 'table') {
      const width = node.children[0]?.children.length ?? 0;
      for (const row of node.children) {
        for (const cell of row.children.slice(width)) hidden.add(cell);
      }
    }
    if ('children' in node) {
      for (const child of node.children) if (!hidden.has(child)) index(child, refs);
    }
  };
  index(tree, referenced);
  // Set 会继续遍历新加入的引用，重复、循环或未定义的脚注不再展开。
  for (const id of referenced) {
    const note = footnotes.get(id);
    if (!note) continue;
    hidden.delete(note.node);
    for (const ref of note.refs) referenced.add(ref);
  }
  return { hidden, definitions };
}
