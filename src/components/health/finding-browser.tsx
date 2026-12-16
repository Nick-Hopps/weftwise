'use client';
import Link from 'next/link';
import { CircleAlert, CircleCheck, CircleMinus } from 'lucide-react';
import type { ReactNode } from 'react';
import { ManagementBrowser } from '@/components/ui/management-browser';
import { Tag } from '@/components/ui/tag';
import { useI18n } from '@/components/i18n-provider';
import type { EnrichedLintFinding, HandledFinding, HealthSnapshot, RemediationStatus } from '@/lib/contracts';
import type { TranslationFunction } from '@/lib/i18n/translator';
import { findingTypeLabel, remediationStatusLabel } from './finding-row';
import { findingHref, sortFindings } from './lint-findings';

export type FindingStatusFilter = 'all' | 'open' | HandledFinding['outcome'];
type RecordView = { finding: EnrichedLintFinding; handled?: HandledFinding; status?: RemediationStatus };

function stateLabel(status: RemediationStatus | undefined, t: TranslationFunction) {
  if (status === 'skipped' || status === 'failed') return t(`health.filter.${status}`);
  return t(status ? remediationStatusLabel(status) : 'health.checkRequired');
}

/** 批量处置只接收 open。只读明细不能借搜索或切换筛选重新进入操作集合。 */
export function findingDirectory(
  snapshot: HealthSnapshot | undefined,
  removedSources: ReadonlySet<string>,
  type: EnrichedLintFinding['type'] | null,
  status: FindingStatusFilter,
  query: string,
  t: TranslationFunction,
  titles: ReadonlyMap<string, string>,
) {
  const rows: RecordView[] = [];
  const all: EnrichedLintFinding[] = [];
  const q = query.trim().toLocaleLowerCase();
  function add(row: RecordView) {
    const f = row.finding;
    if (f.type === 'orphan-source' && f.sourceId && removedSources.has(f.sourceId)) return;
    all.push(f);
    if (type && f.type !== type) return;
    if (status === 'open' && row.handled) return;
    if (status !== 'all' && status !== 'open' && row.status !== status) return;
    if (
      q &&
      ![
        titles.get(f.pageSlug),
        f.description,
        f.pageSlug,
        f.sourceFilename,
        f.subjectSlug,
        f.suggestedFix,
        t(findingTypeLabel(f.type)),
        stateLabel(row.status, t),
      ].some((text) => text?.toLocaleLowerCase().includes(q))
    )
      return;
    rows.push(row);
  }
  const open = snapshot?.findings ?? [];
  for (const finding of sortFindings(open))
    add({ finding, status: snapshot?.remediations[finding.id]?.status });
  for (const handled of snapshot?.handledFindings ?? [])
    add({ finding: handled.finding, status: handled.outcome, handled });
  const visibleIds = new Set(rows.filter((row) => !row.handled).map((row) => row.finding));
  return {
    rows,
    visibleFindings: open.filter((item) => visibleIds.has(item)),
    total: all.length,
    types: [...new Set(all.map((item) => item.type))].sort(),
  };
}

export function FindingBrowser({
  items,
  renderFinding,
  allSubjects,
  titles,
}: {
  titles: ReadonlyMap<string, string>;
  items: RecordView[];
  renderFinding: (finding: EnrichedLintFinding) => ReactNode;
  allSubjects: boolean;
}) {
  const { t } = useI18n();
  return (
    <ManagementBrowser
      items={items}
      identify={({ finding, handled }) => JSON.stringify([finding.subjectId, finding.id, handled?.jobId])}
      label={t('health.findings')}
      detailLabel={t('health.detail')}
      row={({ finding, status, handled }) => {
        const Icon =
          status === 'fixed' ? CircleCheck : handled || status === 'skipped' ? CircleMinus : CircleAlert;
        return (
          <span className="flex items-start gap-3">
            <Icon
              aria-hidden
              size={17}
              className={
                'mt-0.5 shrink-0 ' +
                (status === 'fixed'
                  ? 'text-success'
                  : status === 'skipped'
                    ? 'text-foreground-tertiary'
                    : status === 'failed' || finding.severity === 'critical'
                      ? 'text-danger'
                      : finding.severity === 'warning'
                        ? 'text-warning'
                        : 'text-foreground-secondary')
              }
            />
            <span className="min-w-0">
              <span className="block truncate font-semibold">{t(findingTypeLabel(finding.type))}</span>
              <span className="mt-1 block truncate text-xs text-foreground-secondary">
                {allSubjects ? finding.subjectSlug + ' / ' : ''}
                {titles.get(finding.pageSlug) || finding.pageSlug || finding.sourceFilename || finding.sourceId}
              </span>
              <span className="mt-1 block text-xs text-foreground-tertiary">
                {t(`health.severity.${finding.severity}`)} · {stateLabel(status, t)}
              </span>
            </span>
          </span>
        );
      }}
      detail={({ finding, handled }) => {
        const href = findingHref(finding);
        const evidence = Array.isArray(finding.evidence)
          ? finding.evidence.filter(
              (item) => typeof item?.quote === 'string' && typeof item.pageSlug === 'string',
            )
          : [];
        return (
          <div className="space-y-5">
            {handled ? (
              <div className="space-y-4">
                <Tag
                  tone={
                    handled.outcome === 'fixed'
                      ? 'success'
                      : handled.outcome === 'failed'
                        ? 'danger'
                        : 'neutral'
                  }
                >
                  {stateLabel(handled.outcome, t)}
                </Tag>
                <h2 className="text-xl font-semibold">{t(findingTypeLabel(finding.type))}</h2>
                {href ? (
                  <Link
                    href={href}
                    className="focus-ring block text-sm text-link hover:underline"
                    title={finding.pageSlug}
                  >
                    {titles.get(finding.pageSlug) || finding.pageSlug}
                  </Link>
                ) : (
                  <p className="text-sm">{finding.pageSlug || finding.sourceFilename}</p>
                )}
                <p className="whitespace-pre-wrap text-sm leading-7">{finding.description}</p>
                <p className="text-xs text-foreground-tertiary">
                  {t('health.handledBy')} <code>{handled.jobId}</code>
                </p>
              </div>
            ) : (
              renderFinding(finding)
            )}
            {evidence.length > 0 && (
              <section className="space-y-3 border-t border-border-subtle pt-4">
                <h3 className="text-sm font-semibold">{t('health.evidence')}</h3>
                {evidence.map(({ quote, pageSlug }, index) => (
                  <blockquote
                    key={index}
                    className="space-y-1 border-l-2 border-accent/50 pl-3 text-sm leading-6"
                  >
                    <p className="whitespace-pre-wrap text-foreground-secondary">{quote}</p>
                    <span className="text-xs text-foreground-tertiary">{titles.get(pageSlug) || pageSlug}</span>
                  </blockquote>
                ))}
              </section>
            )}
          </div>
        );
      }}
    />
  );
}
