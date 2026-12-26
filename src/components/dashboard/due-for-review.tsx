'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { useApiFetch } from '@/lib/api-fetch';
import { useUIStore } from '@/stores/ui-store';
import type { MasteryDueResult } from '@/lib/contracts';
import { wikiPageHref } from '@/lib/subject-nav';
import { cn } from '@/lib/cn';

const DAY_MS = 86_400_000;

/** 复习条目的 Wiki 地址：嵌套 slug 分段编码，并携带当前主题参数。 */
export const wikiReviewHref = wikiPageHref;

/**
 * 逾期整天数（下取整，最小 0）。
 *
 * 「今天到期」与「逾期 1 天」的区别对读者是有意义的（前者是节律内，后者已经开始遗忘），
 * 而小时级精度没有意义——间隔重复的最小档位就是 1 天。
 */
export function overdueDays(dueAt: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(dueAt).getTime()) / DAY_MS));
}

/**
 * 「该复习了」清单。
 *
 * 这是 `dueAt` 的第一个消费者。决策 4 的双倍有效期本就是对「系统里没有任何机制提示
 * 用户回去重答」的**补偿**而非替代——没有这个面，`mastered` 只会静默过期回落。
 *
 * **空 / 失败整体不渲染**：它是锦上添花的提醒，不该给首页添噪，也不该在冷启动
 * （零证据）时占位——那会破坏「零证据零回归」。
 */
export function DueForReview({ subjectSlug }: { subjectSlug?: string } = {}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const apiFetch = useApiFetch();
  const subjectId = useUIStore((s) => s.currentSubjectId);
  const storeSlug = useUIStore((s) => s.currentSubjectSlug);
  const resolvedSlug = subjectSlug ?? storeSlug;

  const query = useQuery<MasteryDueResult>({
    queryKey: ['mastery-due', subjectId],
    queryFn: async () => {
      const res = await apiFetch('/api/mastery?due=1');
      if (!res.ok) throw new Error(`GET /api/mastery?due=1 → ${res.status}`);
      return (await res.json()) as MasteryDueResult;
    },
    staleTime: 60_000,
  });

  const data = query.data;
  if (!data || data.entries.length === 0) return null;

  const now = new Date();
  const remaining = data.total - data.entries.length;
  const collapsible = data.entries.length > 3;
  const visible = expanded ? data.entries : data.entries.slice(0, 3);
  const showRemaining = (!collapsible || expanded) && remaining > 0;

  return (
    <section aria-labelledby="due-for-review-heading">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="due-for-review-heading"
            className="flex items-baseline gap-2 text-base font-semibold"
          >
            {t('dashboard.review.title')}
            <span className="rounded-full bg-warning-bg px-2 py-0.5 text-xs font-medium tabular-nums text-warning">
              {data.total}
            </span>
          </h2>
          <p className="mt-1 text-xs text-foreground-tertiary">{t('dashboard.review.hint')}</p>
        </div>
        {collapsible && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="min-h-11 shrink-0 rounded-md px-2 py-1 text-xs font-medium text-accent-strong transition-colors hover:bg-subtle focus-ring lg:min-h-0"
          >
            {t(expanded ? 'dashboard.review.collapse' : 'dashboard.review.expand', {
              count: data.entries.length,
            })}
          </button>
        )}
      </div>
      <ul className="rounded-xl border border-border bg-surface divide-y divide-border-subtle overflow-hidden">
        {visible.map((entry) => {
          const days = overdueDays(entry.dueAt, now);
          return (
            <li key={entry.slug}>
              <Link
                href={wikiReviewHref(entry.slug, resolvedSlug)}
                className="group flex min-h-12 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-subtle focus-ring sm:px-5"
              >
                <RotateCcw
                  className="h-3.5 w-3.5 shrink-0 text-foreground-tertiary transition-colors group-hover:text-accent"
                  aria-hidden
                />
                <span
                  title={entry.title}
                  className="min-w-0 flex-1 truncate text-sm font-medium text-foreground transition-colors group-hover:text-accent-strong"
                >
                  {entry.title}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded-sm px-1.5 py-0.5 text-xs tabular-nums',
                    days === 0 ? 'bg-accent-subtle text-accent-strong' : 'bg-warning-bg text-warning',
                  )}
                >
                  {days === 0
                    ? t('dashboard.review.dueToday')
                    : t('dashboard.review.overdueDays', { count: days })}
                </span>
              </Link>
            </li>
          );
        })}
        {showRemaining && (
          <li className="px-4 py-2 text-xs text-foreground-tertiary sm:px-5">
            {t('dashboard.review.more', { count: remaining })}
          </li>
        )}
      </ul>
    </section>
  );
}
