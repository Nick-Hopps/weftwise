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
    // 取 gray-matter 原始 data 而非 parseFrontmatter 的收窄契约对象——后者会静默丢弃
    // 非契约键、把缺失键物化成 ''/[] 写回，违背「以既有 frontmatter 为基」。
    // 既有页出自系统序列化，YAML 合法是常态；解析失败回落收窄版（宁可收窄不可炸页）。
    frontmatter = {
      ...rawFrontmatterData(existingPageContent),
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

/** 既有页 frontmatter 的原始键值（不收窄、不物化缺省）；非法 YAML 回落契约收窄版。 */
export function rawFrontmatterData(content: string): Record<string, unknown> {
  try {
    const data = matter(content, {}).data;
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  } catch {
    return { ...parseFrontmatter(content).data };
  }
}

/**
 * 剥离把整个产出包起来的 ```markdown / ```md 围栏。防误伤两层：
 * ① 只剥带 markdown/md 语言标注的包裹——模型误包裹几乎总写 ```markdown，而裸 ``` 开头
 *   更可能是正文第一个真实码块（奇偶计数无法区分「整体包裹」与「首尾各一个完整码块」，
 *   两者内部围栏行都是偶数，故不用它做主判定）；
 * ② 剥离后内部围栏行必须成对，奇数说明首尾围栏本是码块边界，放弃剥离。
 */
function stripOuterCodeFence(text: string): string {
  const m = text.match(/^```(?:markdown|md)\s*\n([\s\S]*?)\n```\s*$/);
  if (!m) return text;
  const innerFences = (m[1].match(/^```/gm) ?? []).length;
  return innerFences % 2 === 0 ? m[1] : text;
}
