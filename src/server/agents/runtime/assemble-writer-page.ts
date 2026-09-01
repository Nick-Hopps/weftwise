import matter from 'gray-matter';
import { parseFrontmatter } from '@/server/wiki/frontmatter';
import type { ChangesetEntry } from '@/lib/contracts';

/**
 * writer v7 文本产出 → changeset entry 的确定性组装（难点锚定重构 P1 T3）。
 *
 * 「模型不负责文件格式」：writer 只产 markdown 正文文本；frontmatter 由本函数
 * 从 plan 条目组装（create），或以既有页 frontmatter 为基、只更新 summary/tags
 * （update——title 是页面身份，不因 re-ingest 改动；created/updated 时间戳仍由
 * stampSystemFrontmatter 在提交链路盖章）。模型误带的整体 code fence 包裹与
 * 自作主张的 frontmatter 在此剥离。
 */
export interface WriterPlanItem {
  slug: string;
  title?: string;
  summary?: string;
  tags?: string[];
}

export function assembleWriterPage(opts: {
  item: WriterPlanItem;
  bodyText: string;
  subjectSlug: string;
  /** update 语义时传入既有页完整 markdown（buildFanoutInput 注入的 existingPageContent）。 */
  existingPageContent: string | undefined;
}): ChangesetEntry {
  const { item, subjectSlug, existingPageContent } = opts;

  let body = stripOuterCodeFence(opts.bodyText.trim());
  // 模型自带 frontmatter：丢弃其数据、保留正文（格式归系统所有）。
  if (body.startsWith('---')) {
    body = parseFrontmatter(body).body;
  }
  body = body.trim();
  if (!body) {
    throw new Error(`assembleWriterPage: writer produced an empty body for "${item.slug}"`);
  }

  let frontmatter: Record<string, unknown>;
  if (existingPageContent !== undefined) {
    const existing = parseFrontmatter(existingPageContent).data as Record<string, unknown>;
    frontmatter = {
      ...existing,
      ...(item.summary !== undefined ? { summary: item.summary } : {}),
      ...(item.tags !== undefined ? { tags: item.tags } : {}),
    };
  } else {
    frontmatter = {
      title: item.title ?? item.slug,
      summary: item.summary ?? '',
      tags: item.tags ?? [],
    };
  }

  const content = matter.stringify(`\n${body}\n`, frontmatter);

  // 往返校验：组装产物必须能被单一真相 parser 解析回同一 body（防 YAML 特殊字符破坏文件）。
  const roundTrip = parseFrontmatter(content);
  if (!roundTrip.body.includes(body.slice(0, 64))) {
    throw new Error(`assembleWriterPage: round-trip check failed for "${item.slug}"`);
  }

  return {
    action: existingPageContent !== undefined ? 'update' : 'create',
    path: `wiki/${subjectSlug}/${item.slug}.md`,
    content,
  };
}

/** 剥离把整个产出包起来的 ```markdown / ``` 围栏（只剥最外层整体包裹，不动正文内码块）。 */
function stripOuterCodeFence(text: string): string {
  const m = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/);
  return m ? m[1] : text;
}
