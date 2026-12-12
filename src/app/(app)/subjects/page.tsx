'use client';

import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Layers, Plus, Settings, Upload } from 'lucide-react';
import type { AugmentationLevel, SubjectListEntry } from '@/lib/contracts';
import { useUIStore } from '@/stores/ui-store';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { useSwitchSubject } from '@/hooks/use-switch-subject';
import {
  fetchSubjects,
  importSubject,
  ImportSubjectError,
} from '@/components/subjects/subjects-api';
import { WorkspacePage, WorkspacePageHeader, WorkspaceState } from '@/components/ui/workspace-page';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Tag } from '@/components/ui/tag';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';
import type { MessageKey } from '@/lib/i18n/messages';

const AUGMENTATION_LABEL_KEYS: Record<AugmentationLevel, MessageKey> = {
  off: 'augmentation.off.label',
  light: 'augmentation.light.label',
  standard: 'augmentation.standard.label',
  deep: 'augmentation.deep.label',
};

const SUBJECTS_QUERY_KEY = ['subjects'] as const;

export default function SubjectsPage() {
  const { t } = useI18n();
  const { id: currentSubjectId } = useCurrentSubject();
  const openSubjectDialog = useUIStore((s) => s.openSubjectDialog);
  const switchSubject = useSwitchSubject();

  const { data: subjects = [], isLoading, isError, refetch } = useQuery({
    queryKey: SUBJECTS_QUERY_KEY,
    queryFn: fetchSubjects,
    staleTime: 10_000,
  });

  const sortedSubjects = useMemo(
    () => [...subjects].sort((a, b) => a.name.localeCompare(b.name)),
    [subjects],
  );

  return (
    <WorkspacePage>
      <WorkspacePageHeader
        icon={<Layers aria-hidden />}
        title={t('subjects.page.title')}
        description={t('subjects.page.description')}
        actions={
          <>
            <ImportSubjectButton />
            <Button intent="primary" onClick={() => openSubjectDialog({ mode: 'create' })}>
              <Plus className="h-4 w-4" />
              {t('subjects.new')}
            </Button>
          </>
        }
      />

      {isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-36 animate-pulse rounded-xl border border-border bg-subtle" />
          ))}
        </div>
      ) : isError ? (
        <WorkspaceState
          role="alert"
          title={t('subjects.loadFailed')}
          icon={<AlertTriangle className="text-warning" aria-hidden />}
          action={<Button intent="outline" onClick={() => void refetch()}>{t('common.retry')}</Button>}
        />
      ) : sortedSubjects.length === 0 ? (
        <EmptyState onCreate={() => openSubjectDialog({ mode: 'create' })} />
      ) : (
        <ul className="grid gap-x-4 gap-y-7 pt-2 sm:grid-cols-2 xl:grid-cols-3">
          {sortedSubjects.map((subject) => (
            <li key={subject.id} className="min-w-0">
              <SubjectCard
                subject={subject}
                isActive={subject.id === currentSubjectId}
                onOpen={() =>
                  switchSubject({ id: subject.id, slug: subject.slug }, { navigateTo: '/' })
                }
                onSettings={() => openSubjectDialog({ mode: 'edit', subjectId: subject.id })}
              />
            </li>
          ))}
        </ul>
      )}
    </WorkspacePage>
  );
}

/**
 * 导入归档 zip：选文件 → POST /api/subjects/import。
 * slug 冲突（409 slug-conflict）时用 prompt 请求新 slug 重试一次。
 */
function ImportSubjectButton() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: ({ file, slug }: { file: File; slug?: string }) => importSubject(file, slug),
    onSuccess: () => {
      setError(null);
      queryClient.invalidateQueries({ queryKey: SUBJECTS_QUERY_KEY });
    },
    onError: (err: Error, { file }) => {
      if (err instanceof ImportSubjectError && err.code === 'slug-conflict') {
        const slug = window.prompt(
          t('subjects.importConflict'),
        );
        if (slug?.trim()) {
          mutation.mutate({ file, slug: slug.trim() });
          return;
        }
      }
      setError(err.message);
    },
  });

  return (
    <div className="flex max-w-full flex-wrap items-center gap-2">
      {error && <p className="max-w-60 truncate text-xs text-danger" title={error}>{error}</p>}
      <input
        ref={inputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) {
            setError(null);
            mutation.mutate({ file });
          }
        }}
      />
      <Button intent="outline" loading={mutation.isPending} onClick={() => inputRef.current?.click()}>
        <Upload className="h-3.5 w-3.5" />
        {t('subjects.import')}
      </Button>
    </div>
  );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col items-center rounded-lg border border-dashed border-border bg-surface px-6 py-14 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-subtle">
        <Layers className="h-6 w-6 text-foreground-tertiary" />
      </div>
      <h2 className="text-sm font-semibold text-foreground">{t('subjects.empty.title')}</h2>
      <p className="mt-1 max-w-sm text-sm text-foreground-secondary">
        {t('subjects.empty.description')}
      </p>
      <Button intent="primary" className="mt-4" onClick={onCreate}>
        <Plus className="h-3.5 w-3.5" />
        {t('subjects.empty.action')}
      </Button>
    </div>
  );
}

function SubjectCard({
  subject,
  isActive,
  onOpen,
  onSettings,
}: {
  subject: SubjectListEntry;
  isActive: boolean;
  onOpen: () => void;
  onSettings: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      className={cn(
        'subject-folder group relative h-full rounded-xl border shadow-xs transition-colors',
        isActive
          ? 'subject-folder-current border-accent/60 bg-accent-subtle/50'
          : 'border-border bg-surface hover:border-accent/50 hover:bg-canvas',
      )}
    >
      {/* gear：编辑入口，浮于卡片之上，阻止冒泡到主体按钮。*/}
      <IconButton
        size="base"
        aria-label={t('subjects.settingsFor', { name: subject.name })}
        onClick={(e) => {
          e.stopPropagation();
          onSettings();
        }}
        className="absolute right-3 top-3 z-10 text-foreground-tertiary"
      >
        <Settings />
      </IconButton>

      {/* 主体可点：切换并进入该工作区。*/}
      <button
        type="button"
        onClick={onOpen}
        className="flex h-full w-full min-w-0 flex-col gap-3 rounded-xl p-5 text-left focus-ring"
      >
        <div className="flex w-full min-w-0 items-center gap-2 pr-7">
          <Layers className="h-5 w-5 shrink-0 text-accent" />
          <span className="truncate text-base font-semibold text-foreground">{subject.name}</span>
          {isActive && (
            <Tag tone="accent" size="sm">
              {t('subjects.active')}
            </Tag>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[13px] text-foreground-secondary">
          <span className="tabular-nums">
            {t('subjects.pages', { count: subject.pageCount })}
          </span>
          <span>·</span>
          <span>{t(AUGMENTATION_LABEL_KEYS[subject.augmentationLevel])}</span>
        </div>

        <code className="max-w-full truncate rounded-sm bg-subtle px-2 py-1 font-mono text-xs text-foreground-secondary">{subject.slug}</code>

        {subject.description && (
          <p className="line-clamp-2 break-words text-sm leading-relaxed text-foreground-secondary">{subject.description}</p>
        )}
      </button>
    </div>
  );
}
