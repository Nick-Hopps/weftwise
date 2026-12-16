import { NextRequest, NextResponse } from 'next/server';
import { getSubjectGraph } from '@/server/db/repos/pages-repo';
import { requireAuth } from '@/server/middleware/auth';
import { resolveSubjectFromRequest } from '@/server/middleware/subject';

export const runtime = 'nodejs';

/**
 * GET /api/graph
 * Returns { nodes, edges } for the active subject. Cross-subject edges are
 * dropped — the graph view is one workspace at a time.
 */
export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;

  const resolution = resolveSubjectFromRequest(request);
  if (resolution.error) return resolution.error;
  const { subject } = resolution;

  const { pages, links } = getSubjectGraph(subject.id);
  const inboundCount = new Map<string, number>();
  for (const link of links) {
    inboundCount.set(link.targetSlug, (inboundCount.get(link.targetSlug) || 0) + 1);
  }

  const nodes = pages.map((p) => ({
    id: p.slug,
    label: p.title,
    summary: p.summary.slice(0, 360),
    tags: p.tags.slice(0, 2),
    linkCount: inboundCount.get(p.slug) || 0,
  }));

  const edges = links.map((link) => ({ source: link.sourceSlug, target: link.targetSlug }));

  return NextResponse.json({
    nodes,
    edges,
    meta: {
      source: 'wiki',
      status: 'ready',
      nodeCount: nodes.length,
      edgeCount: edges.length,
      subjectId: subject.id,
      subjectSlug: subject.slug,
    },
  });
}
