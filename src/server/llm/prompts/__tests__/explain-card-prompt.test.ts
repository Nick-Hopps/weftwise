import { describe, expect, it } from 'vitest';
import {
  EXPLAIN_CARD_SYSTEM_PROMPT,
  buildExplainCardUserPrompt,
  parseImageDirective,
} from '../explain-card-prompt';

const base = {
  quote: 'TBN 基',
  anchorMarkdown: '切线空间由 TBN 基定义，……（段落原文）',
  pageTitle: 'Calculating tangent space',
  pageSummary: '切线空间的线性代数机制',
  section: '章节一',
  difficulties: [
    { concept: 'TBN 基', difficulty: 'high', explainForms: ['derivation', 'diagram'], note: '跳步多' },
  ],
  ctx: { language: 'Chinese' },
};

describe('buildExplainCardUserPrompt', () => {
  it('注入语言指令、选区、锚点段落与难点条目', () => {
    const p = buildExplainCardUserPrompt(base);
    expect(p).toContain('OUTPUT LANGUAGE');
    expect(p).toContain('TBN 基');
    expect(p).toContain('段落原文');
    expect(p).toContain('derivation');
    expect(p).toContain('跳步多');
  });

  it('零难点时不渲染难点段（输出不含 DIFFICULTY 标头）', () => {
    const p = buildExplainCardUserPrompt({ ...base, difficulties: [] });
    expect(p).not.toContain('FLAGGED HARD CONCEPTS');
  });

  it('system prompt 声明例图标记行协议', () => {
    expect(EXPLAIN_CARD_SYSTEM_PROMPT).toContain('<!--image:');
  });

  it('携带 mermaid v11 语法纪律（node 与 edge label 特殊字符须引号包裹）', () => {
    expect(EXPLAIN_CARD_SYSTEM_PROMPT).toContain('mermaid v11');
    expect(EXPLAIN_CARD_SYSTEM_PROMPT).toContain('edge labels');
  });
});

describe('parseImageDirective', () => {
  it('剥离末尾标记行并返回图片描述', () => {
    const r = parseImageDirective('解释正文。\n\n<!--image: TBN basis vectors on a curved surface-->');
    expect(r.content).toBe('解释正文。');
    expect(r.imagePrompt).toBe('TBN basis vectors on a curved surface');
  });

  it('无标记时原样返回、imagePrompt 为 null', () => {
    const r = parseImageDirective('纯文字解释。');
    expect(r.content).toBe('纯文字解释。');
    expect(r.imagePrompt).toBeNull();
  });

  it('标记行出现在中间也被剥离（模型不守位次的容错）', () => {
    const r = parseImageDirective('前段。\n<!--image: a diagram-->\n后段。');
    expect(r.content).toBe('前段。\n后段。'); // 精确删标记行本身（连尾换行），不动其余字节

    expect(r.imagePrompt).toBe('a diagram');
  });

  it('空描述的标记视为无图', () => {
    const r = parseImageDirective('正文。\n<!--image:   -->');
    expect(r.content).toBe('正文。');
    expect(r.imagePrompt).toBeNull();
  });

  it('多条标记行全部剥离，imagePrompt 取第一条（评审 Minor-2）', () => {
    const r = parseImageDirective('正文。\n<!--image: first-->\n中段。\n<!--image: second-->');
    expect(r.content).not.toContain('<!--image');
    expect(r.content).toContain('中段。');
    expect(r.imagePrompt).toBe('first');
  });

  it('剥离不折叠卡片内代码块的连续空行', () => {
    const r = parseImageDirective('```js\na();\n\n\nb();\n```\n\n<!--image: x-->');
    expect(r.content).toContain('a();\n\n\nb();');
    expect(r.imagePrompt).toBe('x');
  });
});

it('选区解释按需使用主题背景，留空不添加，避免转述个人背景', () => {
  const plain = buildExplainCardUserPrompt(base);
  expect(buildExplainCardUserPrompt({ ...base, readerContext: '   ' })).toBe(plain);
  const p = buildExplainCardUserPrompt({ ...base, readerContext: '  第一次学向量  ' });
  expect(p).toContain('第一次学向量');
  expect(p).toMatch(/never.*paraphrase/i);
  expect(p).not.toContain('  第一次学向量');
});
