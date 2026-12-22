'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Layers, Plus, Ellipsis, LayoutGrid, List, Upload, X } from 'lucide-react';
import type { AugmentationLevel, SubjectListEntry } from '@/lib/contracts';
import { useUIStore } from '@/stores/ui-store';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { useSwitchSubject } from '@/hooks/use-switch-subject';
import { fetchSubjects, importSubject, ImportSubjectError } from '@/components/subjects/subjects-api';
import { ImportConflictDialog } from '@/components/subjects/import-conflict-dialog';
import { OverlayPortal } from '@/components/ui/overlay-portal';
import { WorkspacePage, WorkspacePageHeader, WorkspaceState } from '@/components/ui/workspace-page';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Tag } from '@/components/ui/tag';
import { FilterInput } from '@/components/ui/filter-input';
import { SubjectBadge } from '@/components/subjects/subject-badge';
import { useI18n } from '@/components/i18n-provider';
import type { MessageKey } from '@/lib/i18n/messages';

const AUGMENTATION_LABEL_KEYS: Record<AugmentationLevel, MessageKey> = {
  off: 'augmentation.off.label',
  light: 'augmentation.light.label',
  standard: 'augmentation.standard.label',
  deep: 'augmentation.deep.label',
};

const SUBJECTS_QUERY_KEY = ['subjects'] as const;

const SHELF_KEY = 'weftwise:subject-view';

export default function SubjectsPage() {
  const { t } = useI18n();
  const { id: currentSubjectId } = useCurrentSubject();
  const openSubjectDialog = useUIStore((s) => s.openSubjectDialog);
  const switchSubject = useSwitchSubject();

  const {
    data: subjects = [],
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: SUBJECTS_QUERY_KEY,
    queryFn: fetchSubjects,
    staleTime: 10_000,
  });

  const [filter, setFilter] = useState('');
  // 主题切换器可能先填好查询缓存。恢复设备视图前保持与服务端相同的骨架。
  const [list, setList] = useState<boolean | null>(null);
  useEffect(() => {
    try {
      setList(localStorage.getItem(SHELF_KEY) === 'list');
    } catch {
      setList(false);
    }
  }, []);
  function chooseView(next: boolean) {
    setList(next);
    try {
      localStorage.setItem(SHELF_KEY, next ? 'list' : 'shelf');
    } catch {
      /* 本次选择仍生效 */
    }
  }
  const sortedSubjects = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    return subjects
      .filter((s) => [s.name, s.slug, s.description].some((text) => text?.toLocaleLowerCase().includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [subjects, filter]);

  return (
    <WorkspacePage>
      <WorkspacePageHeader
        title={t('subjects.library')}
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

      {list !== null && subjects.length > 0 && (
        <div className="flex items-center justify-between gap-3">
          <FilterInput
            className="w-full max-w-xs"
            label={t('subjects.filter')}
            placeholder={t('subjects.search')}
            value={filter}
            onChange={setFilter}
          />
          <div className="flex shrink-0 gap-0.5 rounded-lg border border-border bg-surface p-0.5 shadow-xs">
            {[LayoutGrid, List].map((Icon, index) => {
              const label = t(index ? 'subjects.list' : 'subjects.shelf');
              return (
                <IconButton
                  key={label}
                  size="sm"
                  className="h-8 w-9 aria-pressed:bg-accent-subtle aria-pressed:text-accent-strong"
                  aria-label={label}
                  title={label}
                  aria-pressed={list === !!index}
                  onClick={() => chooseView(!!index)}
                >
                  <Icon aria-hidden />
                </IconButton>
              );
            })}
          </div>
        </div>
      )}
      {list === null || isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-36 animate-pulse rounded-xl border border-border bg-subtle" />
          ))}
        </div>
      ) : isError && !subjects.length ? (
        <WorkspaceState
          role="alert"
          title={t('subjects.loadFailed')}
          icon={<AlertTriangle className="text-warning" aria-hidden />}
          action={
            <Button intent="outline" onClick={() => void refetch()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : subjects.length === 0 ? (
        <EmptyState onCreate={() => openSubjectDialog({ mode: 'create' })} />
      ) : sortedSubjects.length === 0 ? (
        <WorkspaceState
          title={t('subjects.none')}
          action={
            <Button intent="outline" onClick={() => setFilter('')}>
              {t('filters.reset')}
            </Button>
          }
        />
      ) : (
        <ul className="subject-shelf" data-view={list ? 'list' : 'shelf'}>
          {sortedSubjects.map((subject) => (
            <li key={subject.id} className="min-w-0">
              <SubjectCard
                subject={subject}
                isActive={subject.id === currentSubjectId}
                onOpen={() => switchSubject({ id: subject.id, slug: subject.slug }, { navigateTo: '/' })}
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
 * slug 冲突（409 slug-conflict）时打开导入冲突对话框，换 slug 重试。
 */
function ImportSubjectButton() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ file: File; error: string | null } | null>(null);
  const subjectsQuery = useQuery({
    queryKey: SUBJECTS_QUERY_KEY,
    queryFn: fetchSubjects,
    staleTime: 10_000,
  });
  const existingSlugs = useMemo(
    () => (subjectsQuery.data ?? []).map((subject) => subject.slug),
    [subjectsQuery.data],
  );

  const mutation = useMutation({
    mutationFn: ({ file, slug }: { file: File; slug?: string }) => importSubject(file, slug),
    onSuccess: () => {
      setError(null);
      setConflict(null);
      queryClient.invalidateQueries({ queryKey: SUBJECTS_QUERY_KEY });
    },
    onError: (err: Error, { file, slug }) => {
      if (!slug && err instanceof ImportSubjectError && err.code === 'slug-conflict') {
        setConflict({ file, error: null });
        return;
      }
      if (slug) {
        setConflict((current) => (current ? { ...current, error: err.message } : current));
        return;
      }
      setError(err.message);
    },
  });

  return (
    <>
      <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
        {error && (
          <div
            role="alert"
            className="flex max-w-md items-start gap-1.5 whitespace-normal break-words rounded-lg border border-danger-border bg-danger-bg px-2.5 py-1.5 text-xs text-danger"
          >
            <span className="min-w-0 flex-1 whitespace-normal break-words">{error}</span>
            <IconButton
              size="sm"
              aria-label={t('common.close')}
              onClick={() => setError(null)}
              className="shrink-0"
            >
              <X />
            </IconButton>
          </div>
        )}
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
              setConflict(null);
              mutation.mutate({ file });
            }
          }}
        />
        <Button intent="outline" loading={mutation.isPending} onClick={() => inputRef.current?.click()}>
          <Upload className="h-3.5 w-3.5" />
          {t('subjects.import')}
        </Button>
      </div>
      <OverlayPortal>
        {conflict && (
          <ImportConflictDialog
            file={conflict.file}
            existingSlugs={existingSlugs}
            pending={mutation.isPending}
            error={conflict.error}
            onConfirm={(slug) => {
              setConflict((current) => (current ? { ...current, error: null } : current));
              mutation.mutate({ file: conflict.file, slug });
            }}
            onClose={() => {
              if (!mutation.isPending) setConflict(null);
            }}
          />
        )}
      </OverlayPortal>
    </>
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
      <p className="mt-1 max-w-sm text-sm text-foreground-secondary">{t('subjects.empty.description')}</p>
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
      data-subject-color={subject.color ?? 'indigo'}
      className="subject-folder group relative h-full rounded-xl border border-border shadow-xs"
    >
      <button
        type="button"
        onClick={onOpen}
        aria-current={isActive ? 'true' : undefined}
        className="subject-open focus-ring w-full min-w-0 rounded-lg text-left"
      >
        <SubjectBadge subject={subject} size="lg" />
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-2">
            <span title={subject.name} className="truncate text-lg font-semibold tracking-tight">
              {subject.name}
            </span>
            {isActive && (
              <Tag tone="accent" size="sm">
                {t('subjects.active')}
              </Tag>
            )}
          </span>
          <span
            title={subject.description}
            className="mt-1 line-clamp-2 text-[13px] leading-5 text-foreground-secondary [overflow-wrap:anywhere]"
          >
            {subject.description || t('subjects.noDescription')}
          </span>
        </span>
        <span className="subject-counts flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-foreground-tertiary">
          <span>{t('subjects.pages', { count: subject.pageCount })}</span>
          {subject.sourceCount !== undefined && (
            <>
              <span aria-hidden>·</span>
              <span>{t('subjects.sources', { count: subject.sourceCount })}</span>
            </>
          )}
          <span aria-hidden>·</span>
          <span>{t(AUGMENTATION_LABEL_KEYS[subject.augmentationLevel])}</span>
        </span>
        <span
          className="subject-slug min-w-0 truncate font-mono text-[11px] text-foreground-tertiary"
          title={subject.slug}
        >
          {subject.slug}
        </span>
      </button>
      <IconButton
        className="absolute right-3 top-3"
        aria-label={t('subjects.settingsFor', { name: subject.name })}
        title={t('subjects.settingsFor', { name: subject.name })}
        onClick={onSettings}
      >
        <Ellipsis aria-hidden />
      </IconButton>
    </div>
  );
}
