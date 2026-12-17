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

export function rehypeReadingMedia({ math }: { math: boolean }) {
  function visit(parent: Root | Element) {
    parent.children.forEach((node, index) => {
      if (node.type !== 'element' || node.tagName === 'a' || node.tagName === 'button') return;
      let tagName: string;
      let properties: Element['properties'];
      if (node.tagName === 'table') {
        visit(node);
        tagName = 'div';
        properties = { className: ['reader-table'], ...takeBlock(node) };
      } else if (node.tagName === 'pre') {
        const child = node.children[0];
        const code = child?.type === 'element' ? child : node;
        const attrs = code.properties.className;
        const language = Array.isArray(attrs) ? attrs.find((c) => String(c).startsWith('language-')) : '';
        const block = takeBlock(node, code);
        if (math && language === 'language-math') {
          tagName = 'readingformula';
          properties = { display: 'block', ...block };
        } else {
          tagName = 'readingcode';
          properties = { language: String(language || '').slice('language-'.length), ...block };
        }
      } else if (node.tagName === 'img') {
        tagName = 'readingimage';
        properties = { caption: node.properties.alt };
      } else if (
        math &&
        node.tagName === 'code' &&
        Array.isArray(node.properties.className) &&
        node.properties.className.includes('math-inline')
      ) {
        tagName = 'readingformula';
        properties = {};
      } else {
        visit(node);
        return;
      }
      parent.children[index] = { type: 'element', tagName, properties, children: [node] };
    });
  }
  return visit;
}
