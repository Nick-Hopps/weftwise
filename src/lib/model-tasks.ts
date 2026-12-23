import type { TranslationFunction } from './i18n/translator';

/** 仅用于展示，路由是否存在、能否编辑仍由服务端决定。 */
export const modelTaskGroups = {
  reading: ['query', 'explain:card'],
  ingest: [
    'ingest:chunk-summarizer',
    'ingest:planner',
    'ingest:writer',
    'ingest:writer-outline',
    'ingest:writer-section',
    'ingest:enricher',
    'reenrich:supplement',
  ],
  verification: ['ingest:verifier-triage', 'ingest:verifier-apply', 'ingest:verifier'],
  research: ['research:brief', 'research:queries', 'research:triage'],
  maintenance: ['lint', 'fix', 'curate', 'merge', 'split'],
  path: ['reading-path:summary', 'reading-path:order'],
  special: ['ingest:image', 'ingest:image-check', 'embedding'],
  evaluation: ['eval:rubric'],
  other: ['review:page', 'review:adjudicate', 'review:plant'],
} as const;

export type ModelTaskGroup = keyof typeof modelTaskGroups;
type KnownTask = (typeof modelTaskGroups)[ModelTaskGroup][number];
const known = new Map<string, { key: KnownTask; group: ModelTaskGroup }>();
for (const group of Object.keys(modelTaskGroups) as ModelTaskGroup[]) {
  for (const key of modelTaskGroups[group]) known.set(key, { key, group });
}

export function describeTask(task: string, t: TranslationFunction) {
  const entry = known.get(task);
  if (!entry)
    return {
      group: 'other' as const,
      label: task,
      purpose: t('settings.models.unknown'),
      example: t('settings.models.unknownExample'),
    };
  const { key, group } = entry;
  return {
    group,
    label: t(`settings.task.${key}.label`),
    purpose: t(`settings.task.${key}.purpose`),
    example: t(`settings.task.${key}.example`),
  };
}
