import type { MotionProps } from '@/hooks/use-motion-presence';
import { useI18n } from '@/components/i18n-provider';
import { useReaderPopover } from './use-reader-popover';

export interface WikiLinkPeekPreview {
  title: string;
  summary: string;
  subjectName?: string;
  relatedCount?: number;
  tags?: string[];
}

interface WikiLinkPeekProps {
  id?: string;
  anchor?: DOMRect;
  motion?: MotionProps;
  loading: boolean;
  preview: WikiLinkPeekPreview | null;
  noPreviewLabel: string;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}

/** 内容只使用行内元素与纯文本。定位由阅读浮层统一管理。 */
export default function WikiLinkPeek({
  id,
  anchor,
  motion,
  loading,
  preview,
  noPreviewLabel,
  onMouseEnter,
  onMouseLeave,
}: WikiLinkPeekProps) {
  const { t } = useI18n();
  const ref = useReaderPopover<HTMLSpanElement>(anchor);
  return (
    <span
      {...motion}
      id={id}
      ref={ref}
      role="tooltip"
      data-motion="popover"
      className="fixed z-tooltip block w-80 max-w-[calc(100vw-16px)] -translate-x-1/2 rounded-lg border border-border bg-surface p-4 text-foreground shadow-lg"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {loading ? (
        <span className="block h-4 w-3/4 animate-pulse rounded bg-subtle" />
      ) : preview ? (
        <>
          <span className="block truncate text-[15px] font-semibold">{preview.title}</span>
          {preview.subjectName && (
            <span className="mt-1 block truncate text-xs text-accent">
              {[preview.subjectName, ...(preview.tags ?? [])].join(' · ')}
            </span>
          )}
          {preview.summary && (
            <span className="mt-2 line-clamp-3 break-words text-[13px] leading-relaxed text-foreground-secondary">
              {preview.summary}
            </span>
          )}
          {preview.relatedCount !== undefined && (
            <span className="mt-3 block border-t border-border-subtle pt-2 text-xs text-foreground-tertiary">
              {t('reader.connected', { count: preview.relatedCount })}
            </span>
          )}
        </>
      ) : (
        <span className="block text-xs text-foreground-tertiary">{noPreviewLabel}</span>
      )}
    </span>
  );
}
