'use client';

import { useMemo, type ReactNode } from 'react';
import FrontmatterDisplay from './frontmatter-display';
import { readingMetrics } from '@/lib/reading-metrics';
import { renderMarkdown } from '@/lib/markdown-client';
import type { QuizInteractiveContext } from './quiz-block';

interface PageRendererProps {
  content: string;
  /** Kept in props for compatibility with call-sites; unused in read-only mode. */
  rawContent?: string;
  /** Kept in props for call-site compatibility; the re-enrich button that consumed it was removed — do not re-add a usage here. */
  slug: string;
  title?: string;
  tags?: string[];
  sources?: string[];
  created?: string;
  updated?: string;
  titleSlugMap?: Record<string, string>;
  slugTitles?: Record<string, string>;
  /** 标题行右侧动作条节点（透传给 FrontmatterDisplay）。 */
  actions?: ReactNode;
  /** 渲染在 FrontmatterDisplay 之后、正文之前（复用 article 的 reading 宽度）。 */
  headerExtra?: ReactNode;
  subjectSlug?: string;
  /**
   * 正文交互块的能力上下文，**原样透传给 renderMarkdown，本组件不得就地构造**。
   *
   * 因为 `editor-preview.tsx` 就是 `<PageRenderer content slug titleSlugMap />`——
   * 只要这里用自己的 `slug` / `subjectSlug` 拼一个 interactive 出来，
   * 编辑器预览立刻获得判分按钮。能力由最外层知道语境的调用方显式授予（决策 9）。
   */
  interactive?: QuizInteractiveContext;
  /**
   * 保留以兼容调用方；正文统一用 `max-w-reading` 宽测度，分栏时由窄栏自然收窄，
   * 不再额外收紧 measure。
   */
  narrow?: boolean;
}

// 使用服务端阅读偏好，标题、表格、公式和代码各自保持独立字形。
// break-words：长 URL / 长标识符允许折行；[&_pre]：callout 内嵌套的 ASCII 图也要能横滚——
// 两者都是为了正文任何内容都不把 main 撑出横向滚动条（窄屏实测溢出最多 403px）。
export const proseClassName = `
  wiki-prose font-prose text-[length:var(--wiki-body-font-size)] leading-[var(--wiki-line-height)] text-prose-body break-words
  [&>h1:first-child]:hidden
  [&>h1]:mb-5 [&>h1]:mt-12 [&>h1]:font-display [&>h1]:text-[28px] [&>h1]:font-semibold [&>h1]:leading-9 [&>h1]:tracking-normal [&>h1]:text-prose-heading
  [&>h2]:mb-3 [&>h2]:mt-8 [&>h2]:text-[21px] sm:[&>h2]:mt-10 sm:[&>h2]:text-[23px] [&>h2]:font-semibold [&>h2]:leading-8 [&>h2]:tracking-normal [&>h2]:text-prose-heading
  [&>h3]:mb-2.5 [&>h3]:mt-8 [&>h3]:text-[18px] [&>h3]:font-semibold [&>h3]:leading-7 [&>h3]:text-prose-heading
  [&>h4]:mb-2 [&>h4]:mt-6 [&>h4]:text-[16px] [&>h4]:font-semibold [&>h4]:text-prose-heading
  [&>p]:mb-5
  [&>ul]:mb-5 [&>ul]:list-disc [&>ul]:space-y-2 [&>ul]:pl-6
  [&>ol]:mb-5 [&>ol]:list-decimal [&>ol]:space-y-2 [&>ol]:pl-6
  [&>blockquote]:my-6 [&>blockquote]:rounded-r-lg [&>blockquote]:border-l-[3px] [&>blockquote]:border-accent/50 [&>blockquote]:bg-canvas [&>blockquote]:px-5 [&>blockquote]:py-3 [&>blockquote]:text-prose-body
  [&_.callout]:my-6 [&_.callout]:rounded-md [&_.callout]:border-l-[3px] [&_.callout]:bg-subtle/70 [&_.callout]:py-3.5 [&_.callout]:pl-5 [&_.callout]:pr-4
  [&_.callout>p]:mb-2 [&_.callout>p:last-child]:mb-0 [&_.callout>ul]:mb-2 [&_.callout>ul]:pl-5 [&_.callout>ul]:list-disc
  [&_.callout-intuition]:border-amber-400 [&_.callout-example]:border-sky-400 [&_.callout-quiz]:border-[rgb(var(--brand-warp))]
  [&_.callout-background]:border-slate-400 [&_.callout-diagram]:border-teal-400 [&_.callout-pitfall]:border-rose-400
  [&_pre]:overflow-x-auto
  [&>pre]:my-6 [&>pre]:rounded-lg [&>pre]:border [&>pre]:border-border-subtle [&>pre]:bg-prose-code-bg [&>pre]:p-5 [&>pre]:font-mono [&>pre]:text-sm [&>pre]:leading-6 [&>pre]:text-prose-code
  [&_code]:bg-prose-code-bg [&_code]:text-prose-code [&_code]:rounded-sm [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[0.875em] [&_code]:font-mono
  [&>pre_code]:bg-transparent [&>pre_code]:p-0
  [&>hr]:my-10 [&>hr]:border-border-subtle
  [&>table]:my-6 [&>table]:block [&>table]:w-full [&>table]:overflow-x-auto [&>table]:border-collapse [&>table]:text-sm
  [&_th]:border [&_th]:border-border [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold [&_th]:bg-subtle
  [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-2
  [&_img]:mx-auto [&_img]:my-8 [&_img]:h-auto [&_img]:w-auto [&_img]:max-h-[min(24rem,60vh)] [&_img]:max-w-full [&_img]:rounded-md [&_img]:object-contain
  [&_strong]:font-semibold [&_strong]:text-prose-heading
  [&_em]:italic
  [&_.katex-display]:overflow-x-auto [&_.katex-display]:overflow-y-hidden
  [&_a]:text-link [&_a]:transition-colors [&_a]:duration-fast [&_a]:underline [&_a]:decoration-1 [&_a]:underline-offset-4 [&_a]:decoration-link/40 [&_a]:hover:text-link-hover [&_a]:hover:decoration-link-hover
`;

export default function PageRenderer({
  content,
  title,
  tags = [],
  sources = [],
  created = '',
  updated = '',
  titleSlugMap,
  slugTitles,
  actions,
  headerExtra,
  subjectSlug,
  interactive,
}: PageRendererProps) {
  const { minutes } = useMemo(() => readingMetrics(content), [content]);
  const rendered = useMemo(
    () => renderMarkdown(content, titleSlugMap, {
      math: true,
      headingAnchors: true,
      selectionBlocks: true,
      slugTitles,
      interactive,
    }),
    [content, titleSlugMap, slugTitles, interactive],
  );

  return (
    <article className="wiki-article mx-auto w-full min-w-0 max-w-[var(--reading-max-width)] pb-10 pt-5 sm:pb-12 sm:pt-10">
      {title && (
        <FrontmatterDisplay
          title={title}
          tags={tags}
          sources={sources}
          minutes={minutes}
          created={created}
          updated={updated}
          actions={actions}
          subjectSlug={subjectSlug}
        />
      )}
      {headerExtra}
      <div className={`${proseClassName} [&>h2]:scroll-mt-20 [&>h3]:scroll-mt-20 [&>h4]:scroll-mt-20`}>
        {rendered}
      </div>
    </article>
  );
}
