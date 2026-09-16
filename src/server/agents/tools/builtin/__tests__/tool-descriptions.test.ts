import { describe, expect, it } from 'vitest';
import { wikiSearchTool } from '../wiki-search';
import { wikiListTool } from '../wiki-list';
import { wikiInspectTool } from '../wiki-inspect';
import { sourceSearchTool } from '../source-search';
import { sourceReadTool } from '../source-read';
import { wikiCreateTool } from '../wiki-create';
import { wikiUpdateTool } from '../wiki-update';
import { wikiPatchTool } from '../wiki-patch';

/**
 * 工具 description 是模型唯一能看到的「这个工具怎么用」。这里钉住与实现直接对应的可观察事实
 * （默认条数 / 上限 / 翻页方式 / 输入从哪来 / 输出缺什么），改实现时同步改这里。
 * spec：docs/specs/2026-09-16-tool-prompt-alignment.md
 */
describe('builtin tool descriptions 与实现对齐', () => {
  it('wiki.search（基础文案）：混合检索、只返回元数据、默认 8 最多 20', () => {
    const d = wikiSearchTool.description;
    expect(d).toMatch(/hybrid/i);
    expect(d).toMatch(/semantic/i);
    expect(d).toMatch(/wiki\.read/);
    expect(d).toContain('8');
    expect(d).toContain('20');
  });

  it('wiki.list：默认 50 最多 100，nextCursor 非 null 要带 cursor 继续', () => {
    const d = wikiListTool.description;
    expect(d).toContain('50');
    expect(d).toContain('100');
    expect(d).toContain('nextCursor');
    expect(d).toContain('cursor');
    expect(d).toMatch(/same tag and sort/i);
    expect(d).not.toMatch(/keyset/i);
  });

  it('wiki.inspect：不含正文、include 缺省全部、给出 sourceId 供来源工具使用', () => {
    const d = wikiInspectTool.description;
    expect(d).toMatch(/without[\s\S]*body/i);
    expect(d).toMatch(/all four sections|defaults to all/i);
    expect(d).toMatch(/only meaningful when health is included/i);
    expect(d).toContain('sourceId');
    expect(d).toMatch(/source\.search|source\.read/);
  });

  it('source.search：检索的是原始资料而非 wiki 页、确定性词项匹配、默认 5 最多 10、pageSlug 限定关联来源', () => {
    const d = sourceSearchTool.description;
    expect(d).toMatch(/raw source|ingested/i);
    expect(d).toMatch(/not semantic|not a semantic/i);
    expect(d).toContain('5');
    expect(d).toContain('10');
    expect(d).toContain('pageSlug');
    expect(d).toContain('sourceIds');
    expect(d).toContain('source.read');
  });

  it('source.read：chunkId 来自 source.search、省略读整份、默认 8000 最多 20000、nextOffset 续读', () => {
    const d = sourceReadTool.description;
    expect(d).toContain('chunkId');
    expect(d).toContain('source.search');
    expect(d).toContain('nextOffset');
    expect(d).toContain('8000');
    expect(d).toContain('20000');
  });

  it('create / update / patch 的 wikilink 口径统一为 [[page-slug]]', () => {
    for (const tool of [wikiCreateTool, wikiUpdateTool, wikiPatchTool]) {
      expect(tool.description, tool.name).toContain('[[page-slug]]');
      expect(tool.description, tool.name).not.toContain('[[Page Title]]');
    }
  });
});
