import type { Job } from '@/lib/contracts';
import type { ToolSideEffect } from '../types';

export type ToolProfileId =
  | 'query:read'
  | 'query:propose'
  | 'fix:links'
  | 'fix:contradiction'
  | 'curate:auto'
  | 'curate:manual'
  | 'ingest:planner'
  | 'ingest:writer'
  | 'ingest:enricher';

export interface ToolProfile {
  id: ToolProfileId;
  tools: readonly string[];
  allowedSideEffects: readonly ToolSideEffect[];
  requiresApproval: boolean;
  /**
   * 同一工具在此 runner 下的行为与 ToolDef 默认描述不符时，替换模型看到的 description。
   * 键为内部工具名（`wiki.search`），必须在本 profile 的 `tools` 内。ToolDef 本体不动。
   */
  descriptionOverrides?: Readonly<Record<string, string>>;
}

export interface ToolExecutionPolicy {
  profileId: ToolProfileId;
  allowedSideEffects: ReadonlySet<ToolSideEffect>;
  subjectId: string;
  allowedPageSlugs?: ReadonlySet<string>;
  jobCapability?: { jobId: string; jobType: Job['type'] };
}

export interface ToolProfileResolutionContext {
  webSearchConfigured?: boolean;
}

const QUERY_READ_TOOLS = [
  'subject.list',
  'wiki.list',
  'wiki.search',
  'wiki.read',
  'wiki.search_cross_subject',
  'wiki.read_cross_subject',
  'wiki.inspect',
  'source.search',
  'source.read',
  'history.list',
  'history.diff',
  'workflow.status',
  'web.search',
] as const;

const FIX_LINK_TOOLS = [
  'wiki.search',
  'wiki.read',
  'wiki.inspect',
  'source.search',
  'source.read',
  'wiki.link.ensure',
] as const;

const CURATE_AUTO_TOOLS = [
  'wiki.search',
  'wiki.read',
  'wiki.inspect',
  'wiki.merge',
  'wiki.split',
  'wiki.link.ensure',
  'wiki.metadata.patch',
  // 孤页的源页压根没提过目标概念时，link.ensure 要求的「已存在锚点」不存在，
  // 补一句真实相关的话是唯一出路。写侧仍受 allowedSet + update cap + 忠实度护栏三重约束。
  'wiki.patch',
] as const;

/**
 * ingest 流水线的 `ToolContext.search` 是 `overlay-vault.ts::search`——对 slug/title/summary/body
 * 做小写子串 `includes()`，不是 Query/Fix/Curate 侧的混合检索。多词短语不逐字出现就零命中，
 * 所以要明说「用短词」。见 docs/specs/2026-09-16-tool-prompt-alignment.md。
 */
const INGEST_SEARCH_DESCRIPTION =
  'Find existing wiki pages in the current subject whose slug, title, summary, or body contains the query '
  + 'as a case-insensitive substring. This is plain substring matching, not semantic search: pass one short, '
  + 'distinctive term (a word from the expected title), never a sentence. Returns up to 8 (max 20) matches '
  + 'as slug/title/summary only; call wiki.read on a hit to see its content.';

const INGEST_DESCRIPTION_OVERRIDES: Readonly<Record<string, string>> = {
  'wiki.search': INGEST_SEARCH_DESCRIPTION,
};

const PROFILES: Record<ToolProfileId, ToolProfile> = {
  'query:read': {
    id: 'query:read',
    tools: QUERY_READ_TOOLS,
    allowedSideEffects: ['none'],
    requiresApproval: false,
  },
  'query:propose': {
    id: 'query:propose',
    tools: [
      ...QUERY_READ_TOOLS,
      'wiki.preview_change',
      'history.revert',
      'workflow.reenrich.start',
      'workflow.research.start',
      'workflow.cancel',
      'wiki.reenrich',
      'wiki.move',
      'wiki.image.insert',
    ],
    allowedSideEffects: ['none', 'propose'],
    requiresApproval: true,
  },
  'fix:links': {
    id: 'fix:links',
    tools: FIX_LINK_TOOLS,
    allowedSideEffects: ['none', 'update'],
    requiresApproval: false,
  },
  'fix:contradiction': {
    id: 'fix:contradiction',
    tools: [...FIX_LINK_TOOLS, 'wiki.patch', 'wiki.update'],
    allowedSideEffects: ['none', 'update'],
    requiresApproval: false,
  },
  'curate:auto': {
    id: 'curate:auto',
    tools: CURATE_AUTO_TOOLS,
    allowedSideEffects: ['none', 'merge', 'split', 'update'],
    requiresApproval: false,
  },
  'curate:manual': {
    id: 'curate:manual',
    tools: [...CURATE_AUTO_TOOLS, 'wiki.create', 'wiki.delete'],
    allowedSideEffects: ['none', 'merge', 'split', 'update', 'create', 'destructive'],
    requiresApproval: false,
  },
  'ingest:planner': {
    id: 'ingest:planner',
    tools: ['wiki.read', 'wiki.search'],
    allowedSideEffects: ['none'],
    requiresApproval: false,
    descriptionOverrides: INGEST_DESCRIPTION_OVERRIDES,
  },
  'ingest:writer': {
    id: 'ingest:writer',
    tools: ['wiki.read', 'wiki.search'],
    allowedSideEffects: ['none'],
    requiresApproval: false,
    descriptionOverrides: INGEST_DESCRIPTION_OVERRIDES,
  },
  'ingest:enricher': {
    id: 'ingest:enricher',
    tools: ['image.generate'],
    allowedSideEffects: ['none'],
    requiresApproval: false,
  },
};

export function resolveToolProfile(
  profileId: ToolProfileId,
  context: ToolProfileResolutionContext = {},
): ToolProfile {
  const profile = PROFILES[profileId];
  const tools = context.webSearchConfigured === true
    ? profile.tools
    : profile.tools.filter((name) => name !== 'web.search');
  return { ...profile, tools: [...tools], allowedSideEffects: [...profile.allowedSideEffects] };
}

export function createToolExecutionPolicy(
  profile: ToolProfile,
  subjectId: string,
  options: Pick<ToolExecutionPolicy, 'allowedPageSlugs' | 'jobCapability'> = {},
): ToolExecutionPolicy {
  return {
    profileId: profile.id,
    allowedSideEffects: new Set(profile.allowedSideEffects),
    subjectId,
    ...options,
  };
}

export function profileForIngestSkill(skillId: string): ToolProfileId {
  if (skillId === 'ingest-planner') return 'ingest:planner';
  if (skillId === 'ingest-enricher') return 'ingest:enricher';
  return 'ingest:writer';
}
