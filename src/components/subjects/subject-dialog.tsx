'use client';

/**
 * SubjectDialog —— 创建/编辑 subject 的统一弹窗（含删除）。
 * 由 ui-store 的瞬态 subjectDialog 状态驱动，全局挂载一次（providers.tsx）。
 * 单栏布局：基本信息 / 主题外观 / 内容增强；编辑模式追加管理与危险操作。
 * 编辑时头部保留已保存的名称和统计，徽标与底纹跟随草稿外观。
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { refreshWorkspace } from '@/lib/workspace-navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, Download, Lock, Trash2, X } from 'lucide-react';
import { normalizeSubjectSlug, sanitizeSubjectSlugInput } from '@/lib/slug';
import { SubjectCounts } from './subject-counts';
import { AppearancePicker, SubjectBadge } from './subject-badge';
import {
  DEFAULT_SUBJECT_APPEARANCE,
  DEFAULT_AUGMENTATION_LEVEL,
  type AugmentationLevel,
  type SubjectAppearance,
  type SubjectListEntry,
} from '@/lib/contracts';
import { useDialogSession, useMotionPresence } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useUIStore } from '@/stores/ui-store';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { useSwitchSubject } from '@/hooks/use-switch-subject';
import {
  fetchSubjects,
  createSubject,
  SubjectSlugGenerationError,
  patchSubject,
  type PatchSubjectPayload,
  deleteSubject,
  downloadSubjectExport,
} from '@/components/subjects/subjects-api';
import { AugmentationField } from '@/components/subjects/augmentation-field';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { IconButton } from '@/components/ui/icon-button';
import { Tag } from '@/components/ui/tag';
import { cn } from '@/lib/cn';
import { blockImeEnterSubmit } from '@/lib/keyboard';
import { useI18n } from '@/components/i18n-provider';

const SUBJECTS_QUERY_KEY = ['subjects'] as const;

export function SubjectDialog() {
  const dialog = useUIStore((s) => s.subjectDialog);
  const session = useDialogSession(dialog.open);
  const close = useUIStore((s) => s.closeSubjectDialog);
  const focusRef = useDialogFocus(dialog.open, true, close);

  const { present, props } = useMotionPresence(dialog.open ? dialog : null);
  if (!present) return null;
  // 每次打开都有新的状态对象。旧请求可以更新缓存，但不能关闭新表单或导航。
  const closeCurrent = () => {
    if (useUIStore.getState().subjectDialog !== present) return false;
    close();
    return true;
  };

  return (
    <div
      {...props}
      data-motion="dialog"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      className="form-dialog-overlay fixed inset-0 z-command flex items-center justify-center bg-overlay/40 backdrop-blur-sm"
    >
      <div
        ref={focusRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="subject-dialog-title"
        className="form-dialog mx-3 flex max-h-[92dvh] w-full max-w-[540px] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-lg"
      >
        {present.mode === 'create' ? (
          <CreateSubjectBody key={session} onClose={closeCurrent} />
        ) : (
          <EditSubjectBody
            key={session + ':' + present.subjectId}
            subjectId={present.subjectId}
            onClose={closeCurrent}
          />
        )}
      </div>
    </div>
  );
}

function DialogHeader({
  title,
  subtitle,
  subject,
  appearance,
  active,
  onClose,
}: {
  title: string;
  subtitle?: string;
  subject?: SubjectListEntry;
  appearance: SubjectAppearance;
  active?: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      data-dialog-header
      data-subject-color={appearance.color}
      className="subject-dialog-header flex shrink-0 items-center gap-3 px-4 py-4 sm:px-6"
    >
      <SubjectBadge subject={appearance} size="lg" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h2
            id="subject-dialog-title"
            className="line-clamp-2 text-base font-semibold leading-tight tracking-tight text-foreground [overflow-wrap:anywhere] sm:text-lg"
            title={subject?.name}
          >
            {subject ? (
              <>
                <span className="sr-only">{title} </span>
                {subject.name}
              </>
            ) : title}
          </h2>
          {active && (
            <Tag tone="accent" size="sm" className="shrink-0">
              <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
              {t('subjects.active')}
            </Tag>
          )}
        </div>
        {subject ? (
          <p className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs tabular-nums sm:gap-x-3 text-foreground-secondary">
            <SubjectCounts subject={subject} />
          </p>
        ) : (
          <p className="mt-0.5 text-xs text-foreground-secondary">{subtitle}</p>
        )}
      </div>
      <IconButton
        className="h-[34px] w-[34px] shrink-0 rounded-[9px]"
        onClick={onClose}
        aria-label={t('subjects.dialog.close')}
      >
        <X />
      </IconButton>
    </div>
  );
}

function DialogSection({ title, children }: { title: string; children: React.ReactNode }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3 py-4">
      <h3 id={titleId} className="text-sm font-semibold tracking-tight text-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-foreground-secondary">
        {label}
        {hint && <span className="ml-1 font-normal text-foreground-tertiary">({hint})</span>}
      </span>
      {children}
    </label>
  );
}

function DialogFooter({
  error,
  onClose,
  submitLabel,
  pending,
}: {
  error: string | null;
  onClose: () => void;
  submitLabel: string;
  pending: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-border bg-surface px-4 py-3 sm:px-6">
      {error ? (
        <p role="alert" className="max-h-20 min-w-0 basis-full overflow-y-auto text-xs text-danger [overflow-wrap:anywhere] min-[480px]:flex-1">
          {error}
        </p>
      ) : (
        <span className="flex-1" />
      )}
      <Button intent="ghost" type="button" className="shrink-0" onClick={onClose}>
        {t('common.cancel')}
      </Button>
      <Button intent="primary" type="submit" className="shrink-0" loading={pending}>
        {submitLabel}
      </Button>
    </div>
  );
}

function CreateSubjectBody({ onClose }: { onClose: () => boolean }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const switchSubject = useSwitchSubject();

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [appearance, setAppearance] = useState(DEFAULT_SUBJECT_APPEARANCE);
  const [description, setDescription] = useState('');
  const [augmentation, setAugmentation] = useState<AugmentationLevel>(DEFAULT_AUGMENTATION_LEVEL);
  const [error, setError] = useState<string | null>(null);

  // 手填框留空或清空时，提交时再由默认模型生成。
  const effectiveSlug = normalizeSubjectSlug(slug);

  // 同一批提交事件可能先于 isPending 的渲染，需同步拦截。
  const creating = useRef(false);
  const mutation = useMutation({
    mutationFn: createSubject,
    onSettled: () => {
      creating.current = false;
    },
    onSuccess: (subject) => {
      // 乐观写入 ['subjects'] 缓存：确保切到新 subject 时 SubjectsBootstrap 能在列表里找到它，
      // 否则后台 refetch 未回来前 bootstrap 会把它当"悬空选择"强制重置回 general。
      queryClient.setQueryData<SubjectListEntry[]>(SUBJECTS_QUERY_KEY, (old) => {
        const list = old ?? [];
        return list.some((s) => s.id === subject.id)
          ? list
          : [...list, { ...subject, pageCount: 0, sourceCount: 0 }];
      });
      queryClient.invalidateQueries({ queryKey: SUBJECTS_QUERY_KEY });
      if (!onClose()) return;
      // 创建后自动切入新 subject 并落到仪表盘（空态 ingest hero 引导加内容）。
      switchSubject({ id: subject.id, slug: subject.slug }, { navigateTo: '/' });
    },
    onError: (err: Error) => {
      if (err instanceof SubjectSlugGenerationError) {
        setCustomizeOpen(true);
        setError(t('subjects.dialog.slugError'));
      } else {
        setError(err.message);
      }
    },
  });

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (creating.current) return;
    setError(null);
    if (!name.trim()) {
      setError(t('subjects.dialog.nameRequired'));
      return;
    }
    creating.current = true;
    mutation.mutate({
      ...appearance,
      ...(effectiveSlug && { slug: effectiveSlug }),
      name: name.trim(),
      description: description.trim(),
      augmentationLevel: augmentation,
    });
  };

  return (
    <>
      <DialogHeader
        title={t('subjects.dialog.createTitle')}
        subtitle={t('subjects.dialog.createSubtitle')}
        appearance={appearance}
        onClose={onClose}
      />
      <form onSubmit={handleSubmit} onKeyDown={blockImeEnterSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-col divide-y divide-border-subtle overflow-y-auto overscroll-contain px-4 sm:px-6">
          <DialogSection title={t('subjects.dialog.sectionIdentity')}>
            <Field label={t('subjects.dialog.name')}>
              <Input
                className="h-[38px]"
                disabled={mutation.isPending}
                data-initial-focus
                aria-label={t('subjects.dialog.name')}
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('subjects.dialog.namePlaceholder')}
              />
            </Field>

            <div>
              <div className="text-xs font-medium text-foreground-secondary">
                {t('subjects.dialog.slug')}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-foreground-secondary">
                <span>{t('subjects.dialog.slugAuto')}</span>
                {!customizeOpen && (
                  <button
                    type="button"
                    disabled={mutation.isPending}
                    onClick={() => setCustomizeOpen(true)}
                    className="focus-ring inline-flex items-center gap-0.5 rounded py-0.5 font-medium text-accent-strong hover:underline"
                  >
                    <ChevronRight className="h-3 w-3" aria-hidden />
                    {t('subjects.dialog.customizeSlug')}
                  </button>
                )}
              </div>
              {customizeOpen && (
                <div className="motion-content mt-2 space-y-1">
                  <Input
                    disabled={mutation.isPending}
                    value={slug}
                    onChange={(e) => setSlug(sanitizeSubjectSlugInput(e.target.value))}
                    placeholder="frontend-architecture"
                    className="h-9 font-mono text-xs"
                    aria-label={t('subjects.dialog.slug')}
                  />
                  {effectiveSlug && (
                    <p className="text-xs text-foreground-secondary [overflow-wrap:anywhere]">
                      {t('subjects.dialog.slugDescription', { example: `[[${effectiveSlug}:page]]` })}
                    </p>
                  )}
                </div>
              )}
            </div>

            <Field label={t('subjects.dialog.description')} hint={t('subjects.dialog.optional')}>
              <Textarea
                aria-label={t('subjects.dialog.description')}
                placeholder={t('subjects.dialog.descriptionAuto')}
                disabled={mutation.isPending}
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
              />
            </Field>
          </DialogSection>

          <DialogSection title={t('subjects.dialog.sectionAppearance')}>
            <AppearancePicker value={appearance} onChange={setAppearance} disabled={mutation.isPending} />
          </DialogSection>

          <DialogSection title={t('subjects.dialog.augmentation')}>
            <AugmentationField value={augmentation} onChange={setAugmentation} disabled={mutation.isPending} />
          </DialogSection>
        </div>

        <DialogFooter
          error={error}
          onClose={onClose}
          submitLabel={t(mutation.isPending && !effectiveSlug ? 'subjects.dialog.generatingSlug' : 'subjects.dialog.create')}
          pending={mutation.isPending}
        />
      </form>
    </>
  );
}

type SubjectDraft = Omit<PatchSubjectPayload, 'id'>;

function EditSubjectBody({ subjectId, onClose }: { subjectId: string | null; onClose: () => boolean }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const router = useRouter();
  const switchSubject = useSwitchSubject();
  const { id: currentSubjectId } = useCurrentSubject();

  const { data: subjects = [] } = useQuery({
    queryKey: SUBJECTS_QUERY_KEY,
    queryFn: fetchSubjects,
    staleTime: 10_000,
  });
  const subject = useMemo(() => subjects.find((s) => s.id === subjectId), [subjects, subjectId]);

  // 每次打开由 session + subjectId 重新挂载。仅保存改过的字段，其余直接读取最新缓存。
  const [draft, setDraft] = useState<SubjectDraft>({});
  const [error, setError] = useState<string | null>(null);
  const [confirmArmed, setConfirmArmed] = useState(false);
  const initialIcon = subject?.icon ?? DEFAULT_SUBJECT_APPEARANCE.icon;
  const initialColor = subject?.color ?? DEFAULT_SUBJECT_APPEARANCE.color;
  const appearance = { icon: draft.icon ?? initialIcon, color: draft.color ?? initialColor };
  const name = draft.name ?? subject?.name ?? '';
  const description = draft.description ?? subject?.description ?? '';
  const augmentation = draft.augmentationLevel ?? subject?.augmentationLevel ?? DEFAULT_AUGMENTATION_LEVEL;

  // 另一窗口更新了主题后仍需重新确认删除。
  useEffect(() => {
    setConfirmArmed(false);
  }, [subject?.id, subject?.name, subject?.description, subject?.augmentationLevel, initialIcon, initialColor]);

  const patchMutation = useMutation({
    mutationFn: patchSubject,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: SUBJECTS_QUERY_KEY });
      // 改名会同步 index/log 元页面标题（服务端），刷新页面列表让导航树立即显示新标题。
      queryClient.invalidateQueries({ queryKey: ['pages'] });
      if (onClose() && subjectId === useUIStore.getState().currentSubjectId) refreshWorkspace(router);
    },
    onError: (err: Error) => setError(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: deleteSubject,
    onSuccess: ({ subjectId: deletedId, replacement }) => {
      // 删掉最后一个 project 时服务端自动补出接任者：先乐观写进列表缓存，
      // 否则后台 refetch 未回来前 SubjectsBootstrap 会把切换目标当"悬空选择"重置掉。
      const remaining = queryClient.getQueryData<SubjectListEntry[]>(SUBJECTS_QUERY_KEY) ?? [];
      const nextList = replacement ? [replacement] : remaining.filter((s) => s.id !== deletedId);
      queryClient.setQueryData<SubjectListEntry[]>(SUBJECTS_QUERY_KEY, nextList);
      queryClient.invalidateQueries({ queryKey: SUBJECTS_QUERY_KEY });
      onClose();

      // 删的是当前 active project 时必须显式切走：留着悬空的 currentSubjectId
      // 会让侧栏/图/搜索各自拉空数据。非 active 则维持用户当前所在位置。
      if (deletedId === useUIStore.getState().currentSubjectId) {
        const next = replacement ?? nextList[0];
        if (next) switchSubject({ id: next.id, slug: next.slug }, { navigateTo: '/' });
      }
    },
    onError: (err: Error) => {
      setError(err.message);
      setConfirmArmed(false);
    },
  });

  if (!subject) {
    return (
      <>
        <DialogHeader
          title={t('subjects.dialog.settingsTitle')}
          subtitle={t('subjects.dialog.editSubtitle')}
          appearance={DEFAULT_SUBJECT_APPEARANCE}
          onClose={onClose}
        />
        <div className="p-6 text-sm text-foreground-tertiary">{t('common.loading')}</div>
      </>
    );
  }

  // 与当前缓存相同的值不再属于草稿，后续查询可继续更新该字段。
  const baseline = { ...subject, icon: initialIcon, color: initialColor };
  function changeDraft(changes: SubjectDraft) {
    setDraft(previous => {
      const next = { ...previous, ...changes };
      for (const key of Object.keys(changes) as (keyof SubjectDraft)[]) {
        if (changes[key] === baseline[key]) delete next[key];
      }
      return next;
    });
  }

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError(t('subjects.dialog.nameRequired'));
      return;
    }
    patchMutation.mutate({
      id: subject.id,
      ...(name.trim() !== subject.name && { name: name.trim() }),
      ...(draft.description !== undefined && description.trim() !== subject.description && { description: description.trim() }),
      ...(augmentation !== subject.augmentationLevel && { augmentationLevel: augmentation }),
      ...(appearance.icon !== initialIcon && { icon: appearance.icon }),
      ...(appearance.color !== initialColor && { color: appearance.color }),
    });
  };

  const isActive = subject.id === currentSubjectId;

  return (
    <>
      <DialogHeader
        title={t('subjects.dialog.settingsTitle')}
        subject={subject}
        appearance={appearance}
        active={isActive}
        onClose={onClose}
      />
      <form onSubmit={handleSubmit} onKeyDown={blockImeEnterSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-col divide-y divide-border-subtle overflow-y-auto overscroll-contain px-4 sm:px-6">
          <DialogSection title={t('subjects.dialog.sectionIdentity')}>
            <div className="grid gap-3 min-[500px]:grid-cols-2">
              <Field label={t('subjects.dialog.name')}>
                <Input
                  className="h-[38px]"
                  data-initial-focus
                  aria-label={t('subjects.dialog.name')}
                  maxLength={120}
                  value={name}
                  onChange={(e) => changeDraft({ name: e.target.value })}
                />
              </Field>
              <div className="min-w-0">
                <div className="flex items-center justify-between gap-1 text-xs font-medium text-foreground-secondary">
                  {t('subjects.dialog.slug')}
                  <span className="text-[11px] font-normal">{t('subjects.dialog.slugLocked')}</span>
                </div>
                <div className="mt-1.5 flex min-h-[38px] items-center gap-2 rounded-lg border border-border bg-subtle/50 px-3 py-2 text-foreground-secondary">
                  <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <code className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
                    {subject.slug}
                  </code>
                </div>
              </div>
            </div>

            <Field label={t('subjects.dialog.description')} hint={t('subjects.dialog.optional')}>
              <Textarea
                aria-label={t('subjects.dialog.description')}
                placeholder={t('subjects.dialog.descriptionAuto')}
                maxLength={500}
                value={description}
                onChange={(e) => changeDraft({ description: e.target.value })}
                rows={2}
              />
            </Field>
          </DialogSection>

          <DialogSection title={t('subjects.dialog.sectionAppearance')}>
            <AppearancePicker
              value={appearance}
              onChange={changeDraft}
              disabled={patchMutation.isPending}
            />
          </DialogSection>

          <DialogSection title={t('subjects.dialog.augmentation')}>
            <AugmentationField
              value={augmentation}
              onChange={(augmentationLevel) => changeDraft({ augmentationLevel })}
              disabled={patchMutation.isPending}
            />
          </DialogSection>

          <DialogSection title={t('subjects.dialog.sectionManage')}>
            <div className="divide-y divide-dashed divide-border-subtle">
              <div className="subject-manage-row pb-3.5">
                <span className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[9px] border border-border bg-subtle/50 text-foreground-secondary">
                  <Download className="h-4 w-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-semibold text-foreground">
                    {t('subjects.dialog.exportTitle')}
                  </div>
                  <p className="text-xs leading-relaxed text-foreground-secondary">
                    {t('subjects.dialog.exportDescription')}
                  </p>
                </div>
                {/* cookie 鉴权下浏览器直接下载；不用 fetch，避免手动组装 Blob。 */}
                <Button
                  intent="outline"
                  size="sm"
                  type="button"
                  className="shrink-0"
                  onClick={() => downloadSubjectExport(subject.id)}
                >
                  {t('subjects.dialog.exportAction')}
                </Button>
              </div>

              <div className="subject-manage-row pt-3.5">
                <span
                  className={cn(
                    'grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[9px] border',
                    confirmArmed
                      ? 'border-danger-border/40 bg-danger-bg/70 text-danger'
                      : 'border-border bg-subtle/50 text-foreground-secondary',
                  )}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div
                    className={cn(
                      'text-[13px] font-semibold',
                      confirmArmed ? 'text-danger' : 'text-foreground',
                    )}
                  >
                    {t('subjects.dialog.delete')}
                  </div>
                  {confirmArmed ? (
                    <p className="motion-content text-xs leading-relaxed text-danger [overflow-wrap:anywhere]">
                      {t('subjects.dialog.deleteWarning', {
                        name: subject.name,
                        count: subject.pageCount,
                      })}
                    </p>
                  ) : (
                    <p className="text-xs leading-relaxed text-foreground-secondary">
                      {t('subjects.dialog.deleteDescription')}
                    </p>
                  )}
                </div>
                {/* 任何 project 都可删（含 general 与当前 active）：删完为零时服务端补出新 general。 */}
                <Button
                  intent={confirmArmed ? 'danger' : 'outline'}
                  size="sm"
                  type="button"
                  loading={deleteMutation.isPending}
                  className={cn('shrink-0', !confirmArmed && 'subject-delete-btn')}
                  onClick={() => {
                    if (!confirmArmed) {
                      setConfirmArmed(true);
                      return;
                    }
                    deleteMutation.mutate(subject.id);
                  }}
                >
                  {confirmArmed ? t('subjects.dialog.confirmDelete') : t('subjects.dialog.delete')}
                </Button>
              </div>
            </div>
          </DialogSection>
        </div>

        <DialogFooter
          error={error}
          onClose={onClose}
          submitLabel={t('subjects.dialog.save')}
          pending={patchMutation.isPending}
        />
      </form>
    </>
  );
}
