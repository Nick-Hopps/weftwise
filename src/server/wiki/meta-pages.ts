/**
 * 确定性渲染 subject 的两张系统元页：`index.md`（map-of-content）与 `log.md`（变更日志）。
 *
 * 取代原先由无 tools 的 `ingest-indexer` LLM 结构化输出重建这两页的做法：目录/日志本质上
 * 是可从数据库/本次运行信息确定性派生的数据，不需要 LLM 生成，且页数上升后原方案要把
 * 全 subject 页清单塞进 prompt，token 随规模线性增长直至撑爆上下文窗口。
 *
 * 全部为纯函数：不接触 fs/db/LLM，方便单测；调用方（ingest-service）负责取数与落盘。
 */

import { parseFrontmatter, serializeFrontmatter } from './frontmatter';
import type { WikiFrontmatter } from '@/lib/contracts';
import { sortByReadingPath } from '../reading-path/sort';

export interface IndexPageEntry {
  slug: string;
  title: string;
  summary?: string;
  tags?: string[];
}

export type TemplateLang = 'zh' | 'en';

export interface RenderIndexOptions {
  subjectSlug: string;
  subjectName: string;
  language: TemplateLang;
  /** 主题学习路线清单（slug 序列）；缺省按标题排序 */
  order?: readonly string[];
}

export interface RenderLogOptions {
  subjectSlug: string;
  subjectName: string;
  language: TemplateLang;
}

/** log.md 保留的最近条目数（新条目在前，超出的旧条目被截断丢弃）。 */
export const MAX_LOG_ENTRIES = 50;

const INDEX_STRINGS = {
  zh: {
    titleSuffix: '— 索引',
    heading: '# 索引',
    intro: (name: string) => `${name} 主题下的页面，按推荐学习顺序排列。`,
    empty: '本主题暂无页面。',
  },
  en: {
    titleSuffix: '— Index',
    heading: '# Index',
    intro: (name: string) => `Pages in the "${name}" subject, in recommended reading order.`,
    empty: 'This subject has no pages yet.',
  },
} as const;

const LOG_STRINGS = {
  zh: { titleSuffix: '— 变更日志', heading: '# 变更日志', empty: '暂无记录。' },
  en: { titleSuffix: '— Change Log', heading: '# Change Log', empty: 'No entries yet.' },
} as const;

/**
 * 把全局 `wikiLanguage` 设置（自由文本，如 "Chinese" / "English" / 自定义）粗略归一到
 * 固定模板语言二值。命中常见中文关键词（含中文字符本身）判 zh，否则一律 en。
 * 只影响 index/log 的**固定文案**（分组标题、页头），不影响页面标题/摘要本身的语言
 * （那些来自 title/summary 字段，早已按 wikiLanguage 生成）。
 */
export function resolveTemplateLang(language: string): TemplateLang {
  const normalized = language.trim().toLowerCase();
  if (/chinese|mandarin|中文|汉语|漢語/.test(normalized) || /[一-鿿]/.test(language)) {
    return 'zh';
  }
  return 'en';
}

function buildFrontmatter(title: string): WikiFrontmatter {
  return {
    title,
    created: '',
    updated: '',
    tags: ['meta'],
    sources: [],
  };
}

/**
 * 渲染 index.md：按主题学习路线清单（`opts.order`）排列的扁平列表，不分组、不编号；
 * 不在清单中的页按标题追加末尾（见 docs/specs/2026-09-28-reading-path.md D9）。
 * 每个条目为 `[[slug|Title]]`，有摘要则追加 `— <summary>`。wikilink 用 slug 作 target。
 */
export function renderIndexPage(pages: IndexPageEntry[], opts: RenderIndexOptions): string {
  const strings = INDEX_STRINGS[opts.language];
  const lines: string[] = [strings.heading, '', strings.intro(opts.subjectName)];

  if (pages.length === 0) {
    lines.push('', strings.empty);
  } else {
    lines.push('');
    for (const entry of sortByReadingPath(pages, opts.order ?? [])) {
      const link = `[[${entry.slug}|${entry.title}]]`;
      const tail = entry.summary && entry.summary.trim() ? ` — ${entry.summary.trim()}` : '';
      lines.push(`- ${link}${tail}`);
    }
  }

  const title = `${opts.subjectName} ${strings.titleSuffix}`;
  return serializeFrontmatter(buildFrontmatter(title), `${lines.join('\n')}\n`);
}

const TEMPLATE_LANGS: readonly TemplateLang[] = ['zh', 'en'];

/**
 * index intro 的可识别模板（按语言）。旧版「分组索引」文案保留识别，改名时沿用旧文案换名，
 * 以免给仍是分组结构的存量 index 换上「按推荐学习顺序」的说法。
 */
const INTRO_TEMPLATES: Record<TemplateLang, { pattern: RegExp; render: (name: string) => string }[]> = {
  zh: [
    { pattern: /^.+ 主题下的页面，按推荐学习顺序排列。$/, render: INDEX_STRINGS.zh.intro },
    { pattern: /^.+ 主题下所有页面的分组索引。$/, render: (name) => `${name} 主题下所有页面的分组索引。` },
  ],
  en: [
    { pattern: /^Pages in the ".+" subject, in recommended reading order\.$/, render: INDEX_STRINGS.en.intro },
    {
      pattern: /^A grouped index of every page in the ".+" subject\.$/,
      render: (name) => `A grouped index of every page in the "${name}" subject.`,
    },
  ],
};

/**
 * project 改名时把既有元页面换成新名：只动 frontmatter `title`（识别 zh/en 模板后缀）与
 * index 标题下方的首句（识别 zh/en intro 模板），保持页面原有模板语言，其余正文逐字节不动。
 * 判据是模板结构而非旧名，故已漂移的存量（如 title 里残留 slug）也会被纠正；
 * 不符合模板的部分原样跳过。无任何改动返回 null，调用方据此零写入。
 */
export function retitleMetaPage(
  kind: 'index' | 'log',
  markdown: string,
  subjectName: string,
  now: string,
): string | null {
  const { data, body } = parseFrontmatter(markdown);
  const strings = kind === 'index' ? INDEX_STRINGS : LOG_STRINGS;

  let title = data.title;
  const titleLang = TEMPLATE_LANGS.find((lang) => title.endsWith(` ${strings[lang].titleSuffix}`));
  if (titleLang) title = `${subjectName} ${strings[titleLang].titleSuffix}`;

  let nextBody = body;
  if (kind === 'index') {
    const lines = body.split('\n');
    const headingAt = lines.findIndex((line) =>
      TEMPLATE_LANGS.some((lang) => line === INDEX_STRINGS[lang].heading));
    const introAt = headingAt === -1
      ? -1
      : lines.findIndex((line, i) => i > headingAt && line.trim() !== '');
    const template = introAt === -1
      ? undefined
      : TEMPLATE_LANGS.flatMap((lang) => INTRO_TEMPLATES[lang]).find((t) => t.pattern.test(lines[introAt]));
    if (template) {
      lines[introAt] = template.render(subjectName);
      nextBody = lines.join('\n');
    }
  }

  if (title === data.title && nextBody === body) return null;
  return serializeFrontmatter({ ...data, title, updated: now }, nextBody);
}

/**
 * 从既有 log.md 全文解析出条目列表（正文中以 `- ` 开头的行，按原文顺序、去掉前缀）。
 * 不存在（首建）或无可解析条目时返回 `[]`。纯字符串解析，不理解 markdown 语义之外的结构，
 * 但足够可靠——log 条目由本模块自己渲染，格式受控。
 */
export function parseLogEntries(existingLogMd: string | null): string[] {
  if (!existingLogMd) return [];
  const { body } = parseFrontmatter(existingLogMd);
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim());
}

/** 构造本次 ingest 的一条日志文案：`ingested "a.txt", "b.md": N page(s)`。 */
export function buildIngestLogEntry(
  sources: Array<{ filename: string }>,
  pageCount: number,
): string {
  const filenames = sources.map((s) => `"${s.filename}"`).join(', ');
  return `ingested ${filenames}: ${pageCount} page(s)`;
}

/**
 * 渲染 log.md：`entries` 已按新→旧排好序（调用方负责把新条目 unshift 到既有条目前），
 * 本函数只截断到 `MAX_LOG_ENTRIES` 条并套上 frontmatter/表头。
 */
export function renderLogPage(entries: string[], opts: RenderLogOptions): string {
  const strings = LOG_STRINGS[opts.language];
  const capped = entries.slice(0, MAX_LOG_ENTRIES);

  const lines: string[] = [strings.heading, ''];
  if (capped.length === 0) {
    lines.push(strings.empty);
  } else {
    for (const entry of capped) lines.push(`- ${entry}`);
  }

  const title = `${opts.subjectName} ${strings.titleSuffix}`;
  return serializeFrontmatter(buildFrontmatter(title), `${lines.join('\n')}\n`);
}
