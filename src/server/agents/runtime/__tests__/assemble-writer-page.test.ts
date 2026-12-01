import { describe, expect, it } from 'vitest';
import { assembleWriterPage } from '../assemble-writer-page';
import { parseFrontmatter } from '@/server/wiki/frontmatter';

const item = { slug: 'eigenvalues', title: '特征值', summary: '特征值与特征向量', tags: ['linear-algebra'] };

describe('assembleWriterPage', () => {
  it('裸正文 → create entry：plan 提供 frontmatter，路径规范化', () => {
    const entry = assembleWriterPage({
      item,
      bodyText: '# 特征值\n\n正文内容。含 [[rank]] 链接。',
      subjectSlug: 'linear-algebra',
      existingPageContent: undefined,
    });
    expect(entry.action).toBe('create');
    expect(entry.path).toBe('wiki/linear-algebra/eigenvalues.md');
    const { data, body } = parseFrontmatter(entry.content!);
    expect(data.title).toBe('特征值');
    expect(data.summary).toBe('特征值与特征向量');
    expect(data.tags).toEqual(['linear-algebra']);
    expect(body).toContain('[[rank]]');
  });

  it('剥离模型误带的整体 code fence 包裹', () => {
    const entry = assembleWriterPage({
      item,
      bodyText: '```markdown\n# 特征值\n\n正文。\n```',
      subjectSlug: 's',
      existingPageContent: undefined,
    });
    const { body } = parseFrontmatter(entry.content!);
    expect(body.trim().startsWith('# 特征值')).toBe(true);
    expect(body).not.toContain('```markdown');
  });

  it('丢弃模型自带的 frontmatter（模型不负责文件格式），正文保留', () => {
    const entry = assembleWriterPage({
      item,
      bodyText: '---\ntitle: 模型自作主张\nbogus: true\n---\n\n# 正文标题\n\n内容。',
      subjectSlug: 's',
      existingPageContent: undefined,
    });
    const { data, body } = parseFrontmatter(entry.content!);
    expect(data.title).toBe('特征值');
    expect((data as unknown as Record<string, unknown>).bogus).toBeUndefined();
    expect(body).toContain('# 正文标题');
  });

  it('update 语义：保留既有 frontmatter 的其他键与 title，summary/tags 取 plan', () => {
    const existing = [
      '---',
      'title: 旧标题',
      'summary: 旧摘要',
      'tags:',
      '  - old-tag',
      'aliases:',
      '  - eig',
      'sources:',
      '  - src-1',
      '---',
      '',
      '旧正文。',
    ].join('\n');
    const entry = assembleWriterPage({
      item,
      bodyText: '合并后的新正文。',
      subjectSlug: 's',
      existingPageContent: existing,
    });
    expect(entry.action).toBe('update');
    const { data, body } = parseFrontmatter(entry.content!);
    expect(data.title).toBe('旧标题'); // 标题是页面身份，不因 re-ingest 改动
    expect(data.summary).toBe('特征值与特征向量');
    expect(data.aliases).toEqual(['eig']);
    expect(data.sources).toEqual(['src-1']);
    expect(body).toContain('合并后的新正文');
  });

  it('空正文抛错（模型失败宁可让单页重试，不落空页）', () => {
    expect(() =>
      assembleWriterPage({ item, bodyText: '   \n', subjectSlug: 's', existingPageContent: undefined }),
    ).toThrow(/empty/i);
  });

  it('update 语义保留非契约键、不物化缺省键（评审 I-1：取 gray-matter 原始 data）', () => {
    const existing = '---\ntitle: 旧标题\ncustomKey: keep-me\n---\n\n旧正文。';
    const entry = assembleWriterPage({
      item: { slug: 'x', title: 'X' },
      bodyText: '新正文。',
      subjectSlug: 's',
      existingPageContent: existing,
    });
    expect(entry.content).toContain('customKey: keep-me');
    // 既有页无 summary/tags 且 plan 未给 → 不得被物化成 ''/[] 写回
    const raw = entry.content!;
    expect(raw).not.toMatch(/\nsummary: ''\n/);
    expect(raw).not.toMatch(/\ntags: \[\]\n/);
  });

  it('图位原样保留，包括正文以图位开头或结尾（spec 2026-12-01-figure-slots）', () => {
    const slot = ['```figure', 'caption: 八度形状', 'why: 位置关系', '---', '- 三个圆点。', '```'].join('\n');
    for (const body of [`${slot}\n\n正文。`, `正文。\n\n${slot}`, `${slot}\n\n中间。\n\n${slot}`]) {
      const entry = assembleWriterPage({ item, bodyText: body, subjectSlug: 'linear-algebra', existingPageContent: undefined });
      expect(parseFrontmatter(entry.content!).body.trim()).toBe(body);
    }
  });

  it('首尾围栏属于两个真实码块时不误剥（带语言标注 / 裸围栏两种形态）', () => {
    for (const body of [
      '```glsl\nvec3 n;\n```\n\n中间散文。\n\n```glsl\nvec3 t;\n```',
      '```\nplain code\n```\n\n中间散文。\n\n```\ncode2\n```',
    ]) {
      const entry = assembleWriterPage({
        item,
        bodyText: body,
        subjectSlug: 's',
        existingPageContent: undefined,
      });
      const parsed = parseFrontmatter(entry.content!).body;
      expect(parsed).toContain('中间散文');
      expect((parsed.match(/^```/gm) ?? []).length).toBe(4); // 四条围栏行原样保留
    }
  });

  it('组装产物可 round-trip（parse 后 title/body 一致）', () => {
    const entry = assembleWriterPage({
      item,
      bodyText: '正文带 "引号" 与 emoji 🎯。',
      subjectSlug: 's',
      existingPageContent: undefined,
    });
    const { data, body } = parseFrontmatter(entry.content!);
    expect(data.title).toBe('特征值');
    expect(body).toContain('🎯');
  });
});
