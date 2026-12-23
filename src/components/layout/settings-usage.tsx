'use client';

import { useState } from 'react';
import { ChartColumn, Table2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useI18n } from '@/components/i18n-provider';
import { fetchSubjects } from '@/components/subjects/subjects-api';
import { Select } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { apiFetch } from '@/lib/api-fetch';
import type { UsageReport, UsageWindow, UsageSummaryRow, UsageTotals } from '@/lib/contracts';
import { formatTokenCount } from '@/lib/format';
import { UsageCharts } from './usage-charts';
import { SettingsError } from './settings-rows';

export function usageQueryPath(window: UsageWindow, projectId: string): string {
  const base = `/api/usage?window=${window}`;
  return projectId === 'all' ? base : `${base}&subjectId=${encodeURIComponent(projectId)}`;
}

/** 全部项目查询不能自动附加当前工作区的 subjectId。 */
export function UsagePanel() {
  const { t } = useI18n();
  const usageWindowOptions = [
    { value: 'today', label: t('settings.usage.today') },
    { value: '7d', label: t('settings.usage.sevenDays') },
    { value: '30d', label: t('settings.usage.thirtyDays') },
    { value: 'all', label: t('settings.usage.allTime') },
  ] satisfies Array<{ value: UsageWindow; label: string }>;
  const [timeWindow, setTimeWindow] = useState<UsageWindow>('30d');
  const [view, setView] = useState('chart');
  const [projectId, setProjectId] = useState('all');
  const subjectsQuery = useQuery({
    queryKey: ['subjects'],
    queryFn: fetchSubjects,
    staleTime: 30_000,
  });
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['usage', timeWindow, projectId],
    queryFn: async () => {
      const res = await apiFetch(usageQueryPath(timeWindow, projectId));
      if (!res.ok) throw new Error('Failed to load usage');
      return (await res.json()) as UsageReport;
    },
    staleTime: timeWindow === 'today' ? 0 : 30_000,
  });

  if (isError || subjectsQuery.isError)
    return (
      <SettingsError
        title={t('settings.usage.error')}
        onRetry={() => {
          if (isError) void refetch();
          if (subjectsQuery.isError) void subjectsQuery.refetch();
        }}
      />
    );
  const rows = data?.rows ?? [];
  const totals = rows.reduce(
    (acc, r) => ({
      calls: acc.calls + r.calls,
      inputTokens: acc.inputTokens + r.inputTokens,
      outputTokens: acc.outputTokens + r.outputTokens,
    }),
    { calls: 0, inputTokens: 0, outputTokens: 0 },
  );

  return (
    <Tabs value={view} onValueChange={setView} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          value={timeWindow}
          options={usageWindowOptions}
          onChange={setTimeWindow}
          aria-label={t('settings.usage.windowLabel')}
        />
        <Select
          value={projectId}
          aria-label={t('settings.usage.project')}
          disabled={subjectsQuery.isLoading}
          className="min-w-28 flex-1 basis-32"
          onChange={(e) => setProjectId(e.target.value)}
        >
          <option value="all">{t('settings.usage.allProjects')}</option>
          {(subjectsQuery.data ?? []).map((subject) => (
            <option key={subject.id} value={subject.id}>
              {subject.name}
            </option>
          ))}
        </Select>
        <TabsList aria-label={t('settings.usage.view')}>
          <TabsTrigger value="chart" className="gap-1.5 px-2 text-xs">
            <ChartColumn size={14} aria-hidden />{t('settings.usage.chart')}
          </TabsTrigger>
          <TabsTrigger value="table" className="gap-1.5 px-2 text-xs">
            <Table2 size={14} aria-hidden />{t('settings.usage.table')}
          </TabsTrigger>
        </TabsList>
      </div>

      {timeWindow === 'today' && (
        <p className="text-xs text-foreground-secondary">{t('settings.usage.serverDay')}</p>
      )}
      <div className="overflow-hidden rounded-lg border border-border bg-surface">
        {isLoading ? (
          <p className="px-4 py-6 text-center text-xs text-foreground-tertiary">{t('common.loading')}</p>
        ) : rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-foreground-tertiary">{t('settings.usage.empty')}</p>
        ) : (
          <>
            <TabsContent value="chart">
              <UsageCharts
                key={timeWindow + ':' + projectId}
                rows={rows}
                totals={totals}
                trend={data?.trend ?? []}
                hourly={timeWindow === 'today'}
              />
            </TabsContent>
            <TabsContent value="table">
              <UsageTable rows={rows} totals={totals} />
            </TabsContent>
          </>
        )}
      </div>

      <p className="text-xs text-foreground-tertiary">{t('settings.usage.retention')}</p>
    </Tabs>
  );
}

type UsageData = {
  rows: UsageSummaryRow[];
  totals: UsageTotals;
};

function UsageTable({ rows, totals }: UsageData) {
  const { t } = useI18n();
  return (
    <div className="overflow-x-auto">
      <table className="settings-usage w-full text-sm">
        <thead>
          <tr className="border-b border-border bg-subtle/60 text-left text-xs text-foreground-tertiary">
            <th className="py-2 pl-4 pr-2 font-medium">
              {t('settings.usage.task')}
              <span className="usage-compact"> · {t('settings.usage.model')}</span>
            </th>
            <th className="py-2 pr-2 font-medium">{t('settings.usage.model')}</th>
            <th className="py-2 pr-2 text-right font-medium">{t('settings.usage.calls')}</th>
            <th className="py-2 pr-2 text-right font-medium">{t('settings.usage.input')}</th>
            <th className="py-2 pr-4 text-right font-medium">{t('settings.usage.output')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={JSON.stringify([r.task, r.model])} className="border-b border-border/50">
              <td className="py-1.5 pl-4 pr-2 font-mono text-xs">
                {r.task}
                <span className="usage-compact font-sans text-foreground-secondary">{r.model}</span>
              </td>
              <td
                className="max-w-[10rem] truncate py-1.5 pr-2 text-xs text-foreground-secondary"
                title={r.model}
              >
                {r.model}
              </td>
              <td className="py-1.5 pr-2 text-right tabular-nums">{r.calls}</td>
              <td className="py-1.5 pr-2 text-right tabular-nums">{formatTokenCount(r.inputTokens)}</td>
              <td className="py-1.5 pr-4 text-right tabular-nums">{formatTokenCount(r.outputTokens)}</td>
            </tr>
          ))}
          <tr className="bg-subtle/40 font-medium">
            <td className="py-2 pl-4 pr-2 text-xs">{t('settings.usage.total')}</td>
            <td className="py-2 pr-2" />
            <td className="py-2 pr-2 text-right tabular-nums">{totals.calls}</td>
            <td className="py-2 pr-2 text-right tabular-nums">{formatTokenCount(totals.inputTokens)}</td>
            <td className="py-2 pr-4 text-right tabular-nums">{formatTokenCount(totals.outputTokens)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
