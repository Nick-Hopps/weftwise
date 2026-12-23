'use client';

import { useState } from 'react';
import { useI18n } from '@/components/i18n-provider';
import { cn } from '@/lib/cn';
import type { UsagePoint, UsageReport, UsageTotals } from '@/lib/contracts';
import { formatTokenCount } from '@/lib/format';

const tokens = (value: UsageTotals) => value.inputTokens + value.outputTokens;

// 纵轴向上取整，确保缩写后的最大刻度不会低于最高一根柱子。
function chartLimit(peak: number) {
  if (peak === 0) return 0;
  const step = 2 * 10 ** Math.max(0, Math.floor(Math.log10(peak)) - 1);
  return Math.ceil(peak / step) * step;
}

type Props = Pick<UsageReport, 'rows' | 'trend'> & { totals: UsageTotals; hourly: boolean };

export function UsageCharts({ rows, trend, totals, hourly }: Props) {
  const { t, formatNumber } = useI18n();
  const ranked = [...rows].sort((a, b) => tokens(b) - tokens(a));
  const max = tokens(ranked[0]) || 1;
  return (
    <div className="divide-y divide-border text-xs tabular-nums">
      <dl className="grid grid-cols-3 gap-2 bg-subtle/50 px-3 py-3 text-foreground-secondary">
        <div>
          <dt>{t('settings.usage.calls')}</dt>
          <dd className="mt-1 text-lg font-semibold text-foreground">{formatNumber(totals.calls)}</dd>
        </div>
        <div>
          <dt><i className="mr-1.5 inline-block size-2 rounded-sm bg-accent" />{t('settings.usage.input')}</dt>
          <dd className="mt-1 text-lg font-semibold text-foreground" title={formatNumber(totals.inputTokens)}>
            {formatTokenCount(totals.inputTokens)}
          </dd>
        </div>
        <div>
          <dt><i className="mr-1.5 inline-block size-2 rounded-sm bg-success" />{t('settings.usage.output')}</dt>
          <dd className="mt-1 text-lg font-semibold text-foreground" title={formatNumber(totals.outputTokens)}>
            {formatTokenCount(totals.outputTokens)}
          </dd>
        </div>
      </dl>
      {trend.length > 0 && <UsageTrend points={trend} hourly={hourly} />}
      <section className="space-y-3 p-3">
        <h4 className="text-sm font-semibold">{t('settings.usage.ranking')}</h4>
        <ol className="space-y-3.5">
          {ranked.map((row) => (
            <li key={JSON.stringify([row.task, row.model])}>
              <div className="usage-rank mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="font-mono font-medium">{row.task}</span>
                  <span className="text-foreground-secondary">{row.model}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-foreground-secondary">
                    {t('settings.usage.callCount', { count: formatNumber(row.calls) })}
                  </span>
                  <strong className="font-semibold" title={formatNumber(tokens(row))}>
                    {formatTokenCount(tokens(row))}
                  </strong>
                </div>
              </div>
              <div
                role="img"
                aria-label={t('settings.usage.detail', {
                  period: row.task + ' · ' + row.model,
                  calls: row.calls,
                  input: row.inputTokens,
                  output: row.outputTokens,
                })}
                title={t('settings.usage.input') + ' ' + formatNumber(row.inputTokens) + ' · ' +
                  t('settings.usage.output') + ' ' + formatNumber(row.outputTokens)}
                className="flex h-2 overflow-hidden rounded-sm bg-subtle"
              >
                <span className="bg-accent" style={{ width: (row.inputTokens / max) * 100 + '%' }} />
                <span className="bg-success" style={{ width: (row.outputTokens / max) * 100 + '%' }} />
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function UsageTrend({ points, hourly }: { points: UsagePoint[]; hourly: boolean }) {
  const { t, formatNumber } = useI18n();
  const [selected, setSelected] = useState<number | null>(null);
  const last = points.length - 1;
  const index = Math.min(selected ?? last, last);
  const point = points[index];
  const max = chartLimit(Math.max(...points.map(tokens)));
  const title = t(hourly ? 'settings.usage.hourly' : 'settings.usage.daily');
  const detail = t('settings.usage.detail', {
    period: point.period,
    calls: formatNumber(point.calls),
    input: formatNumber(point.inputTokens),
    output: formatNumber(point.outputTokens),
  });
  const ticks = last === 0 ? [0] : last < 4 ? [0, last] : [0, Math.floor(last / 2), last];
  return (
    <section className="p-3">
      <div className="mb-4 flex items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold">{title}</h4>
        <span className="text-foreground-tertiary">{t('settings.usage.serverTime')}</span>
      </div>
      <div className="flex gap-2 text-[11px] text-foreground-tertiary">
        <div aria-hidden className="-my-2 flex h-32 flex-col justify-between text-right">
          <span>{max > 0 && formatTokenCount(max)}</span>
          <span>{max > 0 && formatTokenCount(max / 2)}</span>
          <span>0</span>
        </div>
        <div className="min-w-0 flex-1">
          <div
            role="slider"
            tabIndex={0}
            aria-label={title}
            aria-valuemin={0}
            aria-valuemax={last}
            aria-valuenow={index}
            aria-valuetext={detail}
            className="focus-ring relative flex h-28 cursor-crosshair border-y border-border"
            onKeyDown={(event) => {
              const next: Record<string, number> = {
                ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
                Home: 0, End: last,
              };
              if (!Object.hasOwn(next, event.key)) return;
              event.preventDefault();
              setSelected(Math.max(0, Math.min(last, next[event.key])));
            }}
          >
            <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-border" />
            {points.map((item, i) => (
              <div
                key={item.period}
                className={cn('z-[1] flex min-w-0 flex-1 justify-center', i === index && 'bg-accent/10')}
                onPointerEnter={() => setSelected(i)}
                onClick={() => setSelected(i)}
              >
                <div className="flex w-3/4 max-w-9 flex-col-reverse">
                  <span className="bg-accent" style={{ height: (item.inputTokens / (max || 1)) * 100 + '%' }} />
                  <span className="bg-success" style={{ height: (item.outputTokens / (max || 1)) * 100 + '%' }} />
                </div>
              </div>
            ))}
          </div>
          <div aria-hidden className="relative mt-1 h-4">
            {ticks.map((i) => (
              <span
                key={i}
                className="absolute -translate-x-1/2 whitespace-nowrap"
                style={{ left: `clamp(1rem, ${((i + 0.5) / points.length) * 100}%, 100% - 1rem)` }}
              >
                {hourly ? points[i].period : points[i].period.slice(5).replace('-', '/')}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div aria-hidden className="mt-2 flex flex-wrap justify-center gap-x-4 leading-5 text-foreground-secondary">
        <span>{point.period}</span>
        <span>{t('settings.usage.callCount', { count: formatNumber(point.calls) })}</span>
        <span>{t('settings.usage.input')} {formatNumber(point.inputTokens)}</span>
        <span>{t('settings.usage.output')} {formatNumber(point.outputTokens)}</span>
      </div>
    </section>
  );
}
