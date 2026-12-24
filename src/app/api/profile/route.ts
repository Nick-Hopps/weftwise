import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { resolveUserId } from '@/server/middleware/user';
import { getProfileOrDefault, listTeachingStarts, saveReaderSettings, type UserProfile } from '@/server/db/repos/profiles-repo';
import { StylePrefsSchema } from '@/server/profile/style';
import { TeachingStartSchema, type ReaderSettings } from '@/lib/contracts';

export const runtime = 'nodejs';

function settings(p: UserProfile): ReaderSettings {
  return {
    teachingStarts: listTeachingStarts(p.userId),
    onboarded: p.onboardedAt !== null,
    profile: {
      backgroundSummary: p.backgroundSummary,
      stylePrefs: p.stylePrefs,
      version: p.version,
      onboardedAt: p.onboardedAt,
    },
  };
}

export async function GET(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const userId = resolveUserId(request);
  const p = getProfileOrDefault(userId);
  return NextResponse.json(settings(p));
}

const PutBody = z.object({
  teachingStarts: z.array(TeachingStartSchema)
    .refine(rows => new Set(rows.map(row => row.subjectId)).size === rows.length).optional(),
  backgroundSummary: z.string().max(2000).transform(value => value.trim() ? value : '').optional(),
  stylePrefs: StylePrefsSchema.optional(),
  markOnboarded: z.boolean().optional(),
});

export async function PUT(request: NextRequest) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;
  const userId = resolveUserId(request);

  let parsed: z.infer<typeof PutBody>;
  try {
    parsed = PutBody.parse(await request.json());
  } catch {
    return NextResponse.json({ error: 'Invalid profile body' }, { status: 400 });
  }
  const updated = saveReaderSettings(userId, parsed);
  if (!updated) return NextResponse.json({ error: 'Subject not found' }, { status: 404 });
  return NextResponse.json(settings(updated));
}
