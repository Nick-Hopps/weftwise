import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/server/middleware/auth';
import { usageReport } from '@/server/db/repos/usage-repo';
import * as subjectsRepo from '@/server/db/repos/subjects-repo';
import type { UsageReport, UsageWindow } from '@/lib/contracts';

export const runtime = 'nodejs';

function usageStart(window: UsageWindow, now: number): number | undefined {
  if (window === 'all') return undefined;
  if (window === 'today') return new Date(now).setHours(0, 0, 0, 0);
  return now - (window === '7d' ? 7 : 30) * 86_400_000;
}

/**
 * GET /api/usage?window=today|7d|30d|all&subjectId=<id> — LLM 用量统计。
 * 缺省 subjectId 查询全部项目；显式项目必须存在。只读，仅 requireAuth。
 */
export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;

  const param = request.nextUrl.searchParams.get('window');
  const window: UsageWindow = param === 'today' || param === '7d' || param === 'all' ? param : '30d';
  const rawSubjectId = request.nextUrl.searchParams.get('subjectId')?.trim();
  const subjectId = rawSubjectId || undefined;
  if (subjectId && !subjectsRepo.getById(subjectId)) {
    return NextResponse.json({ error: 'Unknown subjectId' }, { status: 400 });
  }

  const now = Date.now();
  return NextResponse.json<UsageReport>({
    window,
    subjectId: subjectId ?? null,
    ...usageReport({ sinceMs: usageStart(window, now), untilMs: now, hourly: window === 'today', subjectId }),
  });
}
