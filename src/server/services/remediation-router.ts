import { en } from '@/lib/i18n/messages/en';
import type {
  EnrichedLintFinding,
  RemediationAction,
  RemediationPlan,
} from '@/lib/contracts';

// 老客户端继续读取英文 reason，新客户端用同一分支给出的稳定键选择本地文案。
function explain(reasonCode: NonNullable<RemediationPlan['reasonCode']>) {
  return { reasonCode, reason: en[`health.reason.${reasonCode}`] };
}

function assertNever(value: never): never {
  throw new Error(`Unhandled finding type: ${String(value)}`);
}

function action(
  type: RemediationAction['type'],
  label: string,
  href?: string,
): RemediationAction {
  return href
    ? { type, label, destructive: false, href }
    : { type, label, destructive: false };
}

/**
 * 将 finding 映射为无副作用的处置计划；实际执行仍由调用方在用户批准后触发。
 */
export function routeFinding(
  finding: EnrichedLintFinding,
  options: { readOnly?: boolean } = {},
): RemediationPlan {
  let plan: RemediationPlan;
  const sourceId = finding.sourceId?.trim();

  switch (finding.type) {
    case 'missing-frontmatter':
      plan = {
        findingId: finding.id,
        workflow: 'fix',
        status: 'awaiting-approval',
        actions: [action('fix', 'Fix issue')],
        ...explain('missing-frontmatter'),
      };
      break;
    case 'broken-link':
      plan = {
        findingId: finding.id,
        workflow: 'fix',
        status: 'awaiting-approval',
        actions: [action('fix', 'Fix issue')],
        ...explain('broken-link'),
      };
      break;
    case 'missing-crossref':
      plan = {
        findingId: finding.id,
        workflow: 'fix',
        status: 'awaiting-approval',
        actions: [action('fix', 'Fix issue')],
        ...explain('missing-crossref'),
      };
      break;
    case 'contradiction':
      plan = {
        findingId: finding.id,
        workflow: 'fix',
        status: 'awaiting-approval',
        actions: [action('fix', 'Fix issue')],
        ...explain('contradiction'),
      };
      break;
    case 'orphan':
      plan = {
        findingId: finding.id,
        workflow: 'curate',
        status: 'awaiting-approval',
        actions: [action('curate', 'Curate page')],
        ...explain('orphan'),
      };
      break;
    case 'stale-source':
      plan = sourceId
        ? {
            findingId: finding.id,
            workflow: 'source-review',
            status: 'awaiting-approval',
            actions: [
              action(
                'review-source',
                'Review source',
                `/sources/${encodeURIComponent(sourceId)}`,
              ),
            ],
            ...explain('stale-source'),
          }
        : {
            findingId: finding.id,
            workflow: 'source-review',
            status: 'skipped',
            actions: [],
            ...explain('missing-review-source'),
          };
      break;
    case 'coverage-gap':
      plan = {
        findingId: finding.id,
        workflow: 'research',
        status: 'awaiting-approval',
        actions: [action('research', 'Research topic')],
        ...explain('coverage-gap'),
      };
      break;
    case 'orphan-source':
      plan = sourceId
        ? {
            findingId: finding.id,
            workflow: 're-ingest',
            status: 'awaiting-approval',
            actions: [action('re-ingest', 'Re-ingest source')],
            ...explain('orphan-source'),
          }
        : {
            findingId: finding.id,
            workflow: 're-ingest',
            status: 'skipped',
            actions: [],
            ...explain('missing-ingest-source'),
          };
      break;
    case 'thin-page':
      plan = {
        findingId: finding.id,
        workflow: 'research',
        status: 'awaiting-approval',
        actions: [action('research', 'Research topic')],
        ...explain('thin-page'),
      };
      break;
    case 'malformed-math':
      plan = {
        findingId: finding.id,
        workflow: 'fix',
        status: 'awaiting-approval',
        actions: [action('fix', 'Fix issue')],
        ...explain('malformed-math'),
      };
      break;
    default:
      return assertNever(finding.type);
  }

  // All Subjects 视图只隐藏动作，不改变底层处置判断。
  return options.readOnly ? { ...plan, actions: [] } : plan;
}
