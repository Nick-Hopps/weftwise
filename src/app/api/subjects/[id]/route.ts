import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import * as subjectsRepo from '@/server/db/repos/subjects-repo';
import { SubjectError } from '@/server/db/repos/subjects-repo';
import { requireAuth, requireCsrf } from '@/server/middleware/auth';
import { vaultPath } from '@/server/config/env';
import { commitVaultChanges } from '@/server/git/git-service';
import { tryEnqueueSubjectDescription } from '@/server/services/subject-description-enqueue';
import { syncSubjectMetaTitles } from '@/server/services/subject-meta-sync';
import { AugmentationLevelSchema, SubjectAppearanceSchema, type Subject } from '@/lib/contracts';
import { acquireVaultWriteLock } from '@/server/wiki/vault-mutex';
import {
  stageVaultPaths,
  VaultMaintenanceRestoreError,
} from '@/server/wiki/maintenance-files';

export const runtime = 'nodejs';

const PatchSubjectSchema = SubjectAppearanceSchema.partial().extend({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  augmentationLevel: AugmentationLevelSchema.optional(),
});

interface SubjectRouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: SubjectRouteContext) {
  const authError = requireAuth(request);
  if (authError) return authError;

  const { id } = await params;
  const subject = subjectsRepo.getById(id);
  if (!subject) {
    return NextResponse.json({ error: 'Subject not found' }, { status: 404 });
  }
  return NextResponse.json({
    ...subject,
    pageCount: subjectsRepo.countPages(subject.id),
    sourceCount: subjectsRepo.countSources(subject.id),
  });
}

export async function PATCH(request: NextRequest, { params }: SubjectRouteContext) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const { id } = await params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = PatchSubjectSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const { augmentationLevel, ...renameFields } = parsed.data;
    let subject = subjectsRepo.getById(id);
    if (!subject) {
      return NextResponse.json({ error: 'Subject not found' }, { status: 404 });
    }
    if (Object.keys(renameFields).length > 0) {
      subject = subjectsRepo.rename(id, renameFields);
    }
    if (augmentationLevel !== undefined) {
      subject = subjectsRepo.setAugmentationLevel(id, augmentationLevel);
    }
    if (renameFields.description !== undefined && !subject.description) {
      tryEnqueueSubjectDescription(id);
    }
    if (renameFields.name === undefined) return NextResponse.json(subject);

    // 改名是主意图，元页面标题是派生数据：同步失败不回滚改名，但如实回报、不静默。
    let metaPagesSynced = true;
    try {
      await syncSubjectMetaTitles(subject);
    } catch (err) {
      metaPagesSynced = false;
      console.warn(`[subjects] meta page retitle failed for ${subject.slug}`, err);
    }
    return NextResponse.json({ ...subject, metaPagesSynced });
  } catch (err) {
    if (err instanceof SubjectError) {
      const status = err.code === 'not-found' ? 404 : 400;
      return NextResponse.json({ error: err.message, code: err.code }, { status });
    }
    throw err;
  }
}

export async function DELETE(request: NextRequest, { params }: SubjectRouteContext) {
  const authError = requireAuth(request);
  if (authError) return authError;
  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const { id } = await params;
  const subject = subjectsRepo.getById(id);
  if (!subject) {
    return NextResponse.json({ error: 'Subject not found' }, { status: 404 });
  }

  const releaseVault = await acquireVaultWriteLock();
  let staged: ReturnType<typeof stageVaultPaths> | null = null;
  let claim: subjectsRepo.SubjectMaintenanceClaim | null = null;
  let recoveryPending = false;
  // 删完为零时自动补出的接任 project（仅新建时才有值），交给前端切过去。
  let replacement: Subject | null = null;
  try {
    // 先在 DB 内检查 active jobs / 入站引用并领取维护权，再移动任何目录。
    claim = subjectsRepo.beginDeleteMaintenance(id);
    const readingPathDir = vaultPath('.llm-wiki', 'reading-path', claim.slug);
    const targets = [
      vaultPath('wiki', claim.slug),
      vaultPath('raw', claim.slug),
      vaultPath('.llm-wiki', 'sources', claim.slug),
      readingPathDir,
    ];
    staged = stageVaultPaths(targets, {
      markerSubjectId: claim.id,
      expectedEpoch: claim.mutationEpoch,
      subjectIds: [claim.id],
    });
    subjectsRepo.deleteWithContents(id, {
      expectedMutationEpoch: claim.mutationEpoch,
    });
    // 「至少留一个 project」的不变量：仍在 vault 锁内补齐，「零 project」态对前端不可见。
    const ensured = subjectsRepo.ensureDefaultSubject();
    if (ensured.created) replacement = ensured.subject;
  } catch (err) {
    let failure = err;
    recoveryPending = err instanceof VaultMaintenanceRestoreError;
    try {
      if (!recoveryPending) staged?.restore();
    } catch (restoreError) {
      recoveryPending = true;
      failure = restoreError;
    } finally {
      try {
        // manifest 补偿尚未完成时保留 resetting + 旧 epoch，供启动恢复。
        if (claim && !recoveryPending) {
          subjectsRepo.cancelDeleteMaintenance(claim.id, claim.mutationEpoch);
        }
      } finally {
        releaseVault();
      }
    }
    if (failure instanceof SubjectError) {
      const status = failure.code === 'not-found' ? 404 : 409;
      return NextResponse.json({ error: failure.message, code: failure.code }, { status });
    }
    throw failure;
  }

  try {
    await commitVaultChanges(
      `[subject:${claim!.slug}] Delete subject and all contents`,
      [
        `wiki/${claim!.slug}`,
        `raw/${claim!.slug}`,
        `.llm-wiki/sources/${claim!.slug}`,
        `.llm-wiki/reading-path/${claim!.slug}`,
      ],
    );
  } catch {
    // git failure is non-fatal
  } finally {
    staged?.discard();
    releaseVault();
  }

  return NextResponse.json({
    ok: true,
    subjectId: id,
    ...(replacement ? { replacement } : {}),
  });
}
