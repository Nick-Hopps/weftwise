import type { Element, Root } from 'hast';

/** 在 KaTeX 替换 pre/code 前将语义块锚点移到外层，批注才能插在媒体之后。 */
function takeBlock(...elements: Element[]) {
  const block: Element['properties'] = {};
  for (const el of elements) {
    for (const prop of ['data-md-block-start', 'data-md-block-end']) {
      if (el.properties[prop] !== undefined) {
        block[prop] = el.properties[prop];
        delete el.properties[prop];
      }
    }
  }
  return block;
}

export function rehypeReadingMedia({ math, interactive }: { math: boolean; interactive: boolean }) {
  function visit(parent: Root | Element, tools = interactive) {
    parent.children.forEach((node, index) => {
      if (node.type !== 'element') return;
      const display = node.tagName === 'pre';
      const code = display ? node.children[0] : node;
      if (math && code?.type === 'element' && code.tagName === 'code') {
        const classes = code.properties.className;
        if (Array.isArray(classes) && classes.some((c) => c === 'language-math' || c === 'math-inline' || c === 'math-display')) {
          const block = takeBlock(node, code);
          const tex = code.children.map((child) => child.type === 'text' ? child.value : '').join('');
          const leaf: Element = {
            type: 'element', tagName: 'katexleaf', children: [],
            properties: { tex, mode: display ? 'display' : tools ? 'copy' : 'inline', ...(!tools && block) },
          };
          parent.children[index] = display && tools
            ? { type: 'element', tagName: 'readingformula', properties: block, children: [leaf] }
            : leaf;
          return;
        }
      }
      // 链接内照常排版，但整棵子树都不增强媒体。
      if (!tools || node.tagName === 'a' || node.tagName === 'button') {
        visit(node, false);
        return;
      }
      let tagName: string;
      let properties: Element['properties'];
      if (node.tagName === 'table') {
        visit(node);
        tagName = 'div';
        properties = { className: ['reader-table'], ...takeBlock(node) };
      } else if (node.tagName === 'pre') {
        const source = code?.type === 'element' ? code : node;
        const attrs = source.properties.className;
        const language = Array.isArray(attrs) ? attrs.find((c) => String(c).startsWith('language-')) : '';
        tagName = 'readingcode';
        properties = { language: String(language || '').slice('language-'.length), ...takeBlock(node, source) };
      } else if (node.tagName === 'img') {
        tagName = 'readingimage';
        properties = { caption: node.properties.alt };
      } else {
        visit(node);
        return;
      }
      parent.children[index] = { type: 'element', tagName, properties, children: [node] };
    });
  }
  return (tree: Root) => visit(tree);
}
