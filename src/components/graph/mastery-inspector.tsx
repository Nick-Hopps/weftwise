'use client';

/**
 * 掌握度模式的证据面板 —— 这类功能错了是**隐形的**（用户只会觉得「重塑版怎么突然
 * 看不懂了」，不会归因到地图），所以必须能看到系统认为你懂什么、依据是哪几条证据。
 */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, X } from 'lucide-react';
import { withSubjectParam } from '@/lib/subject-nav';
import { IconButton } from '@/components/ui/icon-button';
import { useApiFetch } from '@/lib/api-fetch';
import { useI18n } from '@/components/i18n-provider';
import type { MasteryVerdict } from '@/lib/contracts';

interface MasteryInspectorProps {
  slug: string;
  active?: boolean;
  title?: string;
  showSlug?: boolean;
  subjectSlug?: string;
  onClose: () => void;
  onNavigate?: () => void;
}

export function MasteryInspector({ slug, active = true, title, showSlug, subjectSlug, onClose, onNavigate }: MasteryInspectorProps) {
  const { t } = useI18n();
  const apiFetch = useApiFetch();
  const [attempt, retry] = useState(0);
  const [verdict, setVerdict] = useState<MasteryVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    setVerdict(null);
    setError(null);

    apiFetch(`/api/mastery?slug=${encodeURIComponent(slug)}`, { signal })
      .then(async (res) => {
        if (signal.aborted) return;
        if (!res.ok) throw new Error(`mastery ${res.status}`);
        const data = (await res.json()) as { mastery: MasteryVerdict };
        if (!signal.aborted) setVerdict(data.mastery);
      })
      .catch((err) => {
        // 面板显示错误行，图本身不受影响。
        if (!signal.aborted) setError(err instanceof Error ? err.message : String(err));
      });

    return () => controller.abort();
  }, [active, apiFetch, slug, attempt]);

  const href = subjectSlug ? withSubjectParam('/wiki/' + slug, subjectSlug) : '/wiki/' + slug;

  return (
    <section
      aria-label={t('graph.mastery.inspector')}
      className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-4 text-sm [overflow-wrap:anywhere]"
    >
      <header className="sticky top-0 flex items-center justify-between gap-2 px-3 py-2 border-b border-border-subtle bg-surface/95">
        <div className="min-w-0">
          <h3 title={title || slug} className="truncate text-base font-semibold">
            {title || slug}
          </h3>
          {showSlug && <p className="mt-0.5 text-xs text-foreground-tertiary">{slug}</p>}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <Link
            href={href}
            onClick={(event) => {
              if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) onNavigate?.();
            }}
            aria-label={t('graph.mastery.openPage')}
            title={t('graph.mastery.openPage')}
            className="rounded-md p-2 text-foreground-secondary transition-colors duration-fast hover:text-link focus-ring"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Link>
          <IconButton size="base" onClick={onClose} aria-label={t('graph.mastery.closeInspector')}>
            <X />
          </IconButton>
        </div>
      </header>

      <div className="px-3 py-2.5 space-y-2">
        {error && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
            {t('graph.mastery.loadFailed')}
            <button type="button" onClick={() => retry((value) => value + 1)} className="focus-ring text-link">
              {t('common.retry')}
            </button>
          </div>
        )}

        {!error && !verdict && <div className="h-3 w-2/3 rounded bg-subtle animate-pulse" />}

        {verdict && (
          <>
            <p className="text-foreground-secondary">
              {t(`graph.mastery.${verdict.state}`)}
              <span className="mx-1.5 text-foreground-disabled">·</span>
              {t(`graph.mastery.confidence.${verdict.confidence}`)}
            </p>

            {verdict.expiresAt && (
              <p className="text-foreground-tertiary">
                {t('graph.mastery.expires', { date: formatDate(verdict.expiresAt) })}
              </p>
            )}

            {verdict.recent.length === 0 ? (
              <p className="text-foreground-tertiary italic">{t('graph.mastery.noEvidence')}</p>
            ) : (
              <ul className="space-y-1.5 pt-1 border-t border-border-subtle">
                {verdict.recent.map((row, i) => (
                  <li key={`${row.createdAt}-${i}`} className="flex items-baseline justify-between gap-2">
                    <span className="text-foreground-secondary">
                      {/* kind 必须映射成人话——这是给 vault 主人看的解释面，不是日志；
                          把原始枚举值直接上屏等于没解释。 */}
                      {t(`evidence.kind.${row.kind}`)}
                      {row.anchor && <span className="text-foreground-tertiary"> · {row.anchor}</span>}
                    </span>
                    <time className="shrink-0 tabular-nums text-foreground-tertiary">
                      {formatDate(row.createdAt)}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().slice(0, 10);
}
