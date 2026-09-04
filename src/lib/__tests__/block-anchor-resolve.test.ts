import { describe, expect, it } from 'vitest';
import { resolveBlockStart } from '../block-anchor-resolve';

const body = ['# 标题', '', '第一段内容。', '', '第二段：TBN 基的定义。', '', '第三段。'].join('\n');
const blocks = [
  { start: 0, end: 4 },
  { start: 6, end: 12 },
  { start: 14, end: 26 },
  { start: 28, end: 32 },
];
const anchorFor = (start: number, end: number, markdown: string) => ({
  start, end, markdown, prefix: '', suffix: '', quote: 'q', section: null,
});

describe('resolveBlockStart', () => {
  it('offset 精确命中现有块 → 返回该块 start', () => {
    expect(resolveBlockStart(body, blocks, anchorFor(14, 26, '第二段：TBN 基的定义。'))).toBe(14);
  });

  it('offset 失配但 anchor.markdown 全文唯一 → 重定位到覆盖块', () => {
    // 页面被编辑过，offset 漂移，但段落文本还在
    const idx = body.indexOf('第二段');
    expect(resolveBlockStart(body, blocks, anchorFor(999, 1010, '第二段：TBN 基的定义。'))).toBe(
      blocks.find((b) => b.start <= idx && idx < b.end)!.start,
    );
  });

  it('markdown 不再存在 → null（未锚定降级，spec C2 不静默丢失）', () => {
    expect(resolveBlockStart(body, blocks, anchorFor(999, 1010, '已被删除的段落。'))).toBeNull();
  });

  it('markdown 多处出现（歧义）→ null，不猜', () => {
    const dupBody = '重复段。\n\n重复段。';
    const dupBlocks = [{ start: 0, end: 4 }, { start: 6, end: 10 }];
    expect(resolveBlockStart(dupBody, dupBlocks, anchorFor(50, 54, '重复段。'))).toBeNull();
  });
  it('offset 边界相同但块内容已被等长改写 → 不认第一级，回落唯一性判定', () => {
    // 与服务端 resolveMarkdownBlockAnchor 的第一级一致：offset 命中还不够，
    // 块原文必须相等；否则会把锚点重锚到内容已变的块里按 quote 找，错位上色。
    const rewritten = body.replace('第二段：TBN 基的定义。', '第二段：法线贴图的定义。');
    expect(resolveBlockStart(rewritten, blocks, anchorFor(14, 26, '第二段：TBN 基的定义。'))).toBeNull();
  });
});
