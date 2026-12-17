'use client';

/**
 * SubjectDialog —— 创建/编辑 subject 的统一弹窗（含删除）。
 * 由 ui-store 的瞬态 subjectDialog 状态驱动，全局挂载一次（providers.tsx）。
 * 任何入口（切换器/管理页/空态）经 openSubjectDialog 唤起，已删掉 ?new=1 跳转。
 */

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X, Trash2, ChevronRight, Download } from 'lucide-react';
import { normalizeSubjectSlug, sanitizeSubjectSlugInput } from '@/lib/slug';
import { AppearancePicker } from './subject-badge';
import {
  DEFAULT_SUBJECT_APPEARANCE,
  DEFAULT_AUGMENTATION_LEVEL,
  type AugmentationLevel,
  type SubjectListEntry,
} from '@/lib/contracts';
import { useDialogSession, useMotionPresence } from '@/hooks/use-motion-presence';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useUIStore } from '@/stores/ui-store';
import { useSwitchSubject } from '@/hooks/use-switch-subject';
import {
  fetchSubjects,
  createSubject,
  patchSubject,
  deleteSubject,
  subjectExportUrl,
} from '@/components/subjects/subjects-api';
import { AugmentationField } from '@/components/subjects/augmentation-field';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { IconButton } from '@/components/ui/icon-button';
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
      className="fixed inset-0 z-command flex items-center justify-center bg-overlay/40 backdrop-blur-sm"
    >
      <div
        ref={focusRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="subject-dialog-title"
        className="w-full max-w-lg max-h-[92dvh] mx-3 flex flex-col bg-surface rounded-2xl shadow-lg border border-border overflow-y-auto overscroll-contain"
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

function DialogHeader({ title, onClose }: { title: string; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-between h-14 shrink-0 px-5 border-b border-border">
      <h2 id="subject-dialog-title" className="text-base font-semibold text-foreground">
        {title}
      </h2>
      <IconButton size="base" onClick={onClose} aria-label={t('subjects.dialog.close')}>
        <X />
      </IconButton>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-sm font-medium text-foreground mb-1.5">
        {label}
        {hint && <span className="ml-1 font-normal text-foreground-tertiary">({hint})</span>}
      </label>
      {children}
    </div>
  );
}

function CreateSubjectBody({ onClose }: { onClose: () => boolean }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const switchSubject = useSwitchSubject();

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [appearance, setAppearance] = useState(DEFAULT_SUBJECT_APPEARANCE);
  const [description, setDescription] = useState('');
  const [augmentation, setAugmentation] = useState<AugmentationLevel>(DEFAULT_AUGMENTATION_LEVEL);
  const [error, setError] = useState<string | null>(null);

  // 提交/预览口径：把宽松输入态（可能带末尾连字符）收口为最终规范 slug。
  const effectiveSlug = normalizeSubjectSlug(slug || name);

  const mutation = useMutation({
    mutationFn: createSubject,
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
    onError: (err: Error) => setError(err.message),
  });

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError(t('subjects.dialog.nameRequired'));
      return;
    }
    if (!effectiveSlug) {
      setError(t('subjects.dialog.slugError'));
      setCustomizeOpen(true);
      return;
    }
    mutation.mutate({
      ...appearance,
      slug: effectiveSlug,
      name: name.trim(),
      description: description.trim(),
      augmentationLevel: augmentation,
    });
  };

  return (
    <>
      <DialogHeader title={t('subjects.dialog.createTitle')} onClose={onClose} />
      <form onSubmit={handleSubmit} onKeyDown={blockImeEnterSubmit} className="p-5 space-y-4">
        <Field label={t('subjects.dialog.name')}>
          <Input
            data-initial-focus
            aria-label={t('subjects.dialog.name')}
            maxLength={120}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (!slugTouched) setSlug(normalizeSubjectSlug(e.target.value));
            }}
            placeholder={t('subjects.dialog.namePlaceholder')}
          />
        </Field>

        <div>
          <p className="text-xs text-foreground-secondary">
            URL:{' '}
            <code className="font-mono text-foreground">
              {effectiveSlug || t('subjects.dialog.slugFallback')}
            </code>
          </p>
          {!customizeOpen ? (
            <button
              type="button"
              onClick={() => setCustomizeOpen(true)}
              className="mt-1 inline-flex items-center gap-1 rounded text-[11px] text-foreground-tertiary hover:text-foreground focus-ring"
            >
              <ChevronRight className="h-3 w-3" />
              {t('subjects.dialog.customizeSlug')}
            </button>
          ) : (
            <div className="motion-content mt-2">
              <Input
                value={slug}
                onChange={(e) => {
                  // 宽松规范化保留末尾连字符，用户才能继续输入下一段（横杠可正常输入）。
                  setSlug(sanitizeSubjectSlugInput(e.target.value));
                  setSlugTouched(true);
                }}
                placeholder="frontend-architecture"
                className="font-mono text-xs"
                aria-label={t('subjects.dialog.slug')}
              />
              <p className="mt-1 text-[11px] text-foreground-tertiary">
                {t('subjects.dialog.slugDescription', {
                  example: `[[${effectiveSlug || t('subjects.dialog.slugFallback')}:page]]`,
                })}
              </p>
            </div>
          )}
        </div>

        <Field label={t('subjects.dialog.description')} hint={t('subjects.dialog.optional')}>
          <Textarea
            aria-label={t('subjects.dialog.description')}
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
          />
        </Field>

        <AppearancePicker value={appearance} onChange={setAppearance} disabled={mutation.isPending} />

        <Field label={t('subjects.dialog.augmentation')}>
          <AugmentationField value={augmentation} onChange={setAugmentation} disabled={mutation.isPending} />
        </Field>

        {error && <p className="text-xs text-danger">{error}</p>}

        <div className="flex justify-end gap-2">
          <Button intent="ghost" type="button" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button intent="primary" type="submit" loading={mutation.isPending}>
            {t('subjects.dialog.create')}
          </Button>
        </div>
      </form>
    </>
  );
}

function EditSubjectBody({ subjectId, onClose }: { subjectId: string | null; onClose: () => boolean }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const router = useRouter();
  const switchSubject = useSwitchSubject();

  const { data: subjects = [] } = useQuery({
    queryKey: SUBJECTS_QUERY_KEY,
    queryFn: fetchSubjects,
    staleTime: 10_000,
  });
  const subject = useMemo(() => subjects.find((s) => s.id === subjectId), [subjects, subjectId]);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [augmentation, setAugmentation] = useState<AugmentationLevel>(DEFAULT_AUGMENTATION_LEVEL);
  const [error, setError] = useState<string | null>(null);
  const [appearance, setAppearance] = useState(DEFAULT_SUBJECT_APPEARANCE);
  const [confirmArmed, setConfirmArmed] = useState(false);

  // 只在目标或可编辑字段变化时回填，避免页面数更新覆盖未保存的编辑。
  const recordId = subject?.id;
  const initialName = subject?.name;
  const initialDescription = subject?.description;
  const initialLevel = subject?.augmentationLevel;
  const initialIcon = subject?.icon ?? DEFAULT_SUBJECT_APPEARANCE.icon;
  const initialColor = subject?.color ?? DEFAULT_SUBJECT_APPEARANCE.color;
  useEffect(() => {
    if (recordId && initialName !== undefined && initialLevel !== undefined) {
      setName(initialName);
      setDescription(initialDescription ?? '');
      setAugmentation(initialLevel);
      setAppearance({ icon: initialIcon, color: initialColor });
      setError(null);
      setConfirmArmed(false);
    }
  }, [recordId, initialName, initialDescription, initialLevel, initialIcon, initialColor]);

  const patchMutation = useMutation({
    mutationFn: patchSubject,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: SUBJECTS_QUERY_KEY });
      // 改名会同步 index/log 元页面标题（服务端），刷新页面列表让导航树立即显示新标题。
      queryClient.invalidateQueries({ queryKey: ['pages'] });
      if (onClose() && subjectId === useUIStore.getState().currentSubjectId) router.refresh();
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
        <DialogHeader title={t('subjects.dialog.settingsTitle')} onClose={onClose} />
        <div className="p-4 text-sm text-foreground-tertiary">{t('common.loading')}</div>
      </>
    );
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
      ...(description.trim() !== subject.description && { description: description.trim() }),
      ...(augmentation !== subject.augmentationLevel && { augmentationLevel: augmentation }),
      ...(appearance.icon !== initialIcon && { icon: appearance.icon }),
      ...(appearance.color !== initialColor && { color: appearance.color }),
    });
  };

  return (
    <>
      <DialogHeader title={t('subjects.dialog.settingsTitle')} onClose={onClose} />
      <form onSubmit={handleSubmit} onKeyDown={blockImeEnterSubmit} className="p-5 space-y-4">
        <Field label={t('subjects.dialog.name')}>
          <Input
            data-initial-focus
            aria-label={t('subjects.dialog.name')}
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>

        <Field label={t('subjects.dialog.slug')}>
          <code className="block rounded-md bg-subtle px-2 py-1.5 font-mono text-xs text-foreground-secondary">
            {subject.slug}
          </code>
          <p className="mt-1 text-[11px] text-foreground-tertiary">{t('subjects.dialog.slugImmutable')}</p>
        </Field>

        <Field label={t('subjects.dialog.description')} hint={t('subjects.dialog.optional')}>
          <Textarea
            aria-label={t('subjects.dialog.description')}
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
          />
        </Field>

        <AppearancePicker value={appearance} onChange={setAppearance} disabled={patchMutation.isPending} />

        <Field label={t('subjects.dialog.augmentation')}>
          <AugmentationField
            value={augmentation}
            onChange={setAugmentation}
            disabled={patchMutation.isPending}
          />
        </Field>

        {error && <p className="text-xs text-danger">{error}</p>}

        <div className="flex justify-end gap-2">
          <Button intent="ghost" type="button" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button intent="primary" type="submit" loading={patchMutation.isPending}>
            {t('subjects.dialog.save')}
          </Button>
        </div>
      </form>

      <div className="border-t border-border px-4 py-3">
        <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-foreground-tertiary">
          {t('subjects.dialog.export')}
        </p>
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-foreground-tertiary">{t('subjects.dialog.exportDescription')}</p>
          {/* cookie 鉴权下浏览器直接下载；不用 fetch，避免手动组装 Blob。 */}
          <Button
            intent="outline"
            size="sm"
            type="button"
            onClick={() => window.location.assign(subjectExportUrl(subject.id))}
          >
            <Download className="h-3.5 w-3.5" />
            {t('subjects.dialog.export')}
          </Button>
        </div>
      </div>

      <div className="border-t border-border bg-subtle/40 px-4 py-3">
        <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-foreground-tertiary">
          {t('subjects.dialog.dangerZone')}
        </p>
        {/* 任何 project 都可删（含 general 与当前 active）：删完为零时服务端补出新 general。 */}
        {confirmArmed && (
          <p className="motion-content mb-2 text-xs text-danger">
            {t('subjects.dialog.deleteWarning', { name: subject.name, count: subject.pageCount })}
          </p>
        )}
        <Button
          intent={confirmArmed ? 'danger' : 'outline'}
          size="sm"
          type="button"
          loading={deleteMutation.isPending}
          onClick={() => {
            if (!confirmArmed) {
              setConfirmArmed(true);
              return;
            }
            deleteMutation.mutate(subject.id);
          }}
        >
          <Trash2 className="h-3.5 w-3.5" />
          {confirmArmed ? t('subjects.dialog.confirmDelete') : t('subjects.dialog.delete')}
        </Button>
      </div>
    </>
  );
}
