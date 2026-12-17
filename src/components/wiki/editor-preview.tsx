'use client';

import { useMemo } from 'react';
import { isAlias, isScalar, parseDocument } from 'yaml';
import { repairFrontmatterColons } from '@/lib/frontmatter-colons';
import { editorHeader } from './editor-state';
import PageRenderer from './page-renderer';

interface EditorPreviewProps {
  source: string;
  titleSlugMap?: Record<string, string>;
  slug: string;
}

/**
 * 编辑器预览面板：复用阅读页 PageRenderer 渲染正文，确保 wikilink / callout /
 * mermaid / 数学公式 / 排版与阅读页逐项一致。
 * 不传 title → PageRenderer 跳过 FrontmatterDisplay（仅正文一致）；
 * renderMarkdown 的 remarkFrontmatter 会自动剥离 `---` frontmatter 块。
 */
export function EditorPreview({ source, titleSlugMap, slug }: EditorPreviewProps) {
  const title = useMemo(() => {
    const header = editorHeader(source);
    if (!header) return slug;
    try {
      const parse = (block: string) => parseDocument(block, { logLevel: 'silent' });
      let doc = parse(header[1]);
      if (doc.errors.length) {
        const fixed = repairFrontmatterColons(header[0]);
        const repaired = fixed && editorHeader(fixed);
        if (!repaired) return slug;
        doc = parse(repaired[1]);
        if (doc.errors.length) return slug;
      }
      // 仅解析标题指向的一个标量，不展开整个文件头里的嵌套或循环别名。
      const title = doc.get('title', true);
      const node = isAlias(title) ? title.resolve(doc) : title;
      return isScalar(node) && typeof node.value === 'string' && node.value.trim() ? node.value : slug;
    } catch {
      // 输入中的半个 YAML 字段仍应允许预览正文。
      return slug;
    }
  }, [source, slug]);
  return (
    <>
      <h2 className="mx-auto max-w-[var(--reading-max-width)] break-words pt-8 text-[26px] font-semibold text-prose-heading">
        {title}
      </h2>
      <PageRenderer content={source} slug={slug} titleSlugMap={titleSlugMap} />
    </>
  );
}
