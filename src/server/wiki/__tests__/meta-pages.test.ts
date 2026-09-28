import { describe, expect, it } from 'vitest';
import {
  renderIndexPage,
  renderLogPage,
  parseLogEntries,
  buildIngestLogEntry,
  resolveTemplateLang,
  retitleMetaPage,
  MAX_LOG_ENTRIES,
  type IndexPageEntry,
} from '../meta-pages';
import { parseFrontmatter, serializeFrontmatter } from '../frontmatter';

describe('resolveTemplateLang', () => {
  it('detects Chinese from common wikiLanguage values', () => {
    expect(resolveTemplateLang('Chinese')).toBe('zh');
    expect(resolveTemplateLang('中文')).toBe('zh');
    expect(resolveTemplateLang('简体中文')).toBe('zh');
  });

  it('falls back to English for anything else', () => {
    expect(resolveTemplateLang('English')).toBe('en');
    expect(resolveTemplateLang('Japanese')).toBe('en');
    expect(resolveTemplateLang('')).toBe('en');
  });
});

describe('renderIndexPage', () => {
  const subjectSlug = 'general';

  it('按学习路线清单渲染扁平列表：无分组、无编号，未入清单的页按标题追加末尾', () => {
    const pages: IndexPageEntry[] = [
      { slug: 'b-page', title: 'B Page', summary: 'about b', tags: ['alpha'] },
      { slug: 'a-page', title: 'A Page', summary: 'about a', tags: ['alpha'] },
      { slug: 'z-page', title: 'Z Page', summary: '', tags: [] },
      { slug: 'c-page', title: 'C Page', summary: 'about c', tags: ['beta'] },
    ];
    const md = renderIndexPage(pages, {
      subjectSlug, subjectName: 'General', language: 'en', order: ['c-page', 'gone', 'b-page'],
    });
    const { data, body } = parseFrontmatter(md);
    expect(data.title).toContain('Index');
    expect(data.tags).toEqual(['meta']);
    expect(body).toContain('Pages in the "General" subject, in recommended reading order.');
    expect(body).not.toMatch(/^## /m);
    expect(body).not.toMatch(/^\s*\d+\. /m);

    const entries = body.split('\n').filter((l) => l.startsWith('- '));
    expect(entries).toEqual([
      '- [[c-page|C Page]] — about c',
      '- [[b-page|B Page]] — about b',
      '- [[a-page|A Page]] — about a',
      '- [[z-page|Z Page]]',
    ]);
  });

  it('无清单时按标题排序', () => {
    const md = renderIndexPage(
      [
        { slug: 'b', title: 'B', summary: '' },
        { slug: 'a', title: 'A', summary: '' },
      ],
      { subjectSlug, subjectName: 'General', language: 'en' },
    );
    const entries = parseFrontmatter(md).body.split('\n').filter((l) => l.startsWith('- '));
    expect(entries).toEqual(['- [[a|A]]', '- [[b|B]]']);
  });

  it('renders an empty-but-valid index page for a subject with no pages', () => {
    const md = renderIndexPage([], { subjectSlug, subjectName: 'General', language: 'en' });
    const { data, body } = parseFrontmatter(md);
    expect(data.title).toContain('Index');
    expect(body.trim().length).toBeGreaterThan(0);
  });

  it('uses zh template strings when language=zh', () => {
    const md = renderIndexPage(
      [{ slug: 'a', title: 'A', summary: '', tags: [] }],
      { subjectSlug, subjectName: 'General', language: 'zh' },
    );
    const { body } = parseFrontmatter(md);
    expect(body).toContain('General 主题下的页面，按推荐学习顺序排列。');
    expect(body).not.toContain('未分类');
  });

  it('never produces duplicate slugs and preserves all input pages', () => {
    const pages: IndexPageEntry[] = Array.from({ length: 5 }, (_, i) => ({
      slug: `p${i}`,
      title: `P${i}`,
      summary: '',
      tags: i % 2 === 0 ? ['even'] : ['odd'],
    }));
    const md = renderIndexPage(pages, { subjectSlug, subjectName: 'General', language: 'en' });
    for (const p of pages) {
      expect(md).toContain(`[[${p.slug}|${p.title}]]`);
    }
  });
});

describe('parseLogEntries + buildIngestLogEntry + renderLogPage', () => {
  it('parseLogEntries extracts bullet lines from an existing log body', () => {
    const existing = '---\ntitle: General — Change Log\ntags: [meta]\n---\n# Change Log\n\n- entry one\n- entry two\n';
    expect(parseLogEntries(existing)).toEqual(['entry one', 'entry two']);
  });

  it('parseLogEntries returns [] for null/empty input', () => {
    expect(parseLogEntries(null)).toEqual([]);
  });

  it('buildIngestLogEntry formats filenames and page count', () => {
    const line = buildIngestLogEntry([{ filename: 'doc.txt' }], 3);
    expect(line).toBe('ingested "doc.txt": 3 page(s)');
  });

  it('buildIngestLogEntry supports multiple sources', () => {
    const line = buildIngestLogEntry([{ filename: 'a.txt' }, { filename: 'b.md' }], 5);
    expect(line).toBe('ingested "a.txt", "b.md": 5 page(s)');
  });

  it('renderLogPage puts new entries first and preserves order', () => {
    const md = renderLogPage(['new entry', 'old entry 1', 'old entry 2'], {
      subjectSlug: 'general',
      subjectName: 'General',
      language: 'en',
    });
    const { data, body } = parseFrontmatter(md);
    expect(data.title).toContain('Change Log');
    const lines = body.split('\n').filter((l) => l.trim().startsWith('- '));
    expect(lines[0]).toContain('new entry');
    expect(lines[1]).toContain('old entry 1');
    expect(lines[2]).toContain('old entry 2');
  });

  it('renderLogPage truncates to MAX_LOG_ENTRIES, keeping the most recent', () => {
    const entries = Array.from({ length: MAX_LOG_ENTRIES + 10 }, (_, i) => `entry ${i}`);
    const md = renderLogPage(entries, { subjectSlug: 'general', subjectName: 'General', language: 'en' });
    const { body } = parseFrontmatter(md);
    const lines = body.split('\n').filter((l) => l.trim().startsWith('- '));
    expect(lines).toHaveLength(MAX_LOG_ENTRIES);
    expect(lines[0]).toContain('entry 0');
    expect(lines[MAX_LOG_ENTRIES - 1]).toContain(`entry ${MAX_LOG_ENTRIES - 1}`);
  });
});

describe('retitleMetaPage', () => {
  const NOW = '2026-09-23T00:00:00.000Z';
  const pages: IndexPageEntry[] = [
    { slug: 'a-page', title: 'A Page', summary: 'about a', tags: ['alpha'] },
  ];

  function stamp(md: string): string {
    const { data, body } = parseFrontmatter(md);
    return serializeFrontmatter(
      { ...data, created: '2026-01-01T00:00:00.000Z', updated: '2026-01-02T00:00:00.000Z' },
      body,
    );
  }

  it('zh index：title 与首句换成新名，其余正文逐字节不动，updated 刷新、created 保留', () => {
    const before = stamp(renderIndexPage(pages, { subjectSlug: 's', subjectName: '旧名', language: 'zh' }));
    const after = retitleMetaPage('index', before, '新名', NOW)!;
    const { data, body } = parseFrontmatter(after);
    expect(data.title).toBe('新名 — 索引');
    expect(data.created).toBe('2026-01-01T00:00:00.000Z');
    expect(data.updated).toBe(NOW);
    const expected = parseFrontmatter(
      renderIndexPage(pages, { subjectSlug: 's', subjectName: '新名', language: 'zh' }),
    ).body;
    expect(body).toBe(expected);
  });

  it('en index：保持英文模板换名', () => {
    const before = renderIndexPage(pages, { subjectSlug: 's', subjectName: 'Old', language: 'en' });
    const after = retitleMetaPage('index', before, 'New', NOW)!;
    const { data, body } = parseFrontmatter(after);
    expect(data.title).toBe('New — Index');
    expect(body).toContain('Pages in the "New" subject, in recommended reading order.');
    expect(body).not.toContain('"Old"');
  });

  it('log：zh/en 只换 title，正文不动', () => {
    for (const language of ['zh', 'en'] as const) {
      const before = renderLogPage(['ingested "x.md": 1 page(s)'], { subjectSlug: 's', subjectName: 'Old', language });
      const after = retitleMetaPage('log', before, 'New', NOW)!;
      const suffix = language === 'zh' ? '— 变更日志' : '— Change Log';
      expect(parseFrontmatter(after).data.title).toBe(`New ${suffix}`);
      expect(parseFrontmatter(after).body).toBe(parseFrontmatter(before).body);
    }
  });

  it('已是当前名时返回 null（零写入）', () => {
    const idx = renderIndexPage(pages, { subjectSlug: 's', subjectName: '同名', language: 'zh' });
    const log = renderLogPage([], { subjectSlug: 's', subjectName: '同名', language: 'zh' });
    expect(retitleMetaPage('index', idx, '同名', NOW)).toBeNull();
    expect(retitleMetaPage('log', log, '同名', NOW)).toBeNull();
  });

  it('漂移存量（title 里是 slug）不依赖旧名也能纠正', () => {
    const before = renderIndexPage(pages, {
      subjectSlug: 'music-theory-guitar', subjectName: 'music-theory-guitar', language: 'zh',
    });
    const after = retitleMetaPage('index', before, '基础乐理', NOW)!;
    expect(parseFrontmatter(after).data.title).toBe('基础乐理 — 索引');
    expect(parseFrontmatter(after).body).toContain('基础乐理 主题下的页面，按推荐学习顺序排列。');
  });

  it('旧版分组索引的 intro 仍被识别，并保持旧版文案换名', () => {
    for (const [intro, expected] of [
      ['旧名 主题下所有页面的分组索引。', '新名 主题下所有页面的分组索引。'],
      ['A grouped index of every page in the "旧名" subject.', 'A grouped index of every page in the "新名" subject.'],
    ] as const) {
      const legacy = serializeFrontmatter(
        { title: '旧名 — 索引', created: '', updated: '', tags: ['meta'], sources: [] },
        `# 索引\n\n${intro}\n\n## alpha\n\n- [[a|A]]\n`,
      );
      const after = retitleMetaPage('index', legacy, '新名', NOW)!;
      expect(parseFrontmatter(after).body).toContain(expected);
      expect(parseFrontmatter(after).body).toContain('## alpha');
    }
  });

  it('不符合模板的 title 与正文行原样跳过', () => {
    const custom = serializeFrontmatter(
      { title: '自定义标题', created: '', updated: '', tags: ['meta'], sources: [] },
      '# 索引\n\n手写说明。\n\n- [[x|X 主题下所有页面的分组索引。]]\n',
    );
    expect(retitleMetaPage('index', custom, '新名', NOW)).toBeNull();
  });

  it('index 页面条目行即使含 intro 字样也不被替换', () => {
    const tricky: IndexPageEntry[] = [
      { slug: 'b', title: 'B', summary: 'X 主题下所有页面的分组索引。', tags: [] },
    ];
    const before = renderIndexPage(tricky, { subjectSlug: 's', subjectName: '旧名', language: 'zh' });
    const after = retitleMetaPage('index', before, '新名', NOW)!;
    expect(parseFrontmatter(after).body).toContain('- [[b|B]] — X 主题下所有页面的分组索引。');
  });
});
