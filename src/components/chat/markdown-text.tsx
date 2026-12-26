'use client';

import { memo, useMemo } from 'react';
import { cn } from '@/lib/cn';
import { renderMarkdown } from '@/lib/markdown-client';

// 流式更新只解析发生变化的回复。
export default memo(function MarkdownText({ content }: { content: string }) {
  // 与阅读页正文同管线：math 必须显式开启（renderMarkdown 缺省关闭）。
  const rendered = useMemo(() => renderMarkdown(content, undefined, { math: true }), [content]);
  return (
    <div className={cn(
      'min-w-0 max-w-full overflow-x-auto text-sm leading-[22px] text-foreground',
      '[&>h1]:text-lg [&>h1]:font-semibold [&>h1]:text-foreground [&>h1]:mt-3 [&>h1]:mb-1',
      '[&>h2]:text-base [&>h2]:font-semibold [&>h2]:text-foreground [&>h2]:mt-3 [&>h2]:mb-1',
      '[&>h3]:text-sm [&>h3]:font-semibold [&>h3]:text-foreground [&>h3]:mt-3 [&>h3]:mb-1',
      '[&>p]:mb-2',
      '[&>ul]:ml-4 [&>ul]:list-disc [&>ul]:mb-2',
      '[&>ol]:ml-4 [&>ol]:list-decimal [&>ol]:mb-2',
      '[&>pre]:bg-prose-code-bg [&>pre]:text-prose-code [&>pre]:rounded-md [&>pre]:p-3 [&>pre]:my-2 [&>pre]:overflow-x-auto [&>pre]:text-xs [&>pre]:font-mono',
      '[&_code]:bg-prose-code-bg [&_code]:text-prose-code [&_code]:rounded-sm [&_code]:px-1 [&_code]:text-xs [&_code]:font-mono',
      '[&>pre_code]:bg-transparent [&>pre_code]:p-0',
      '[&_a]:text-accent [&_a]:underline [&_a]:decoration-accent/40 [&_a]:underline-offset-4 [&_a]:hover:decoration-accent',
      '[&>blockquote]:border-l-2 [&>blockquote]:border-prose-quote [&>blockquote]:pl-3 [&>blockquote]:py-0.5 [&>blockquote]:my-2 [&>blockquote]:italic [&>blockquote]:text-foreground-secondary',
      '[&>table]:my-2 [&>table]:min-w-full [&>table]:table-fixed [&>table]:border-collapse [&>table]:text-xs',
      '[&_th]:break-words [&_th]:border [&_th]:border-border [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold',
      '[&_td]:break-words [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1',
    )}>
      {rendered}
    </div>
  );
});
