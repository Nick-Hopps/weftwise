import React, { type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function WorkspacePage({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'workspace-page mx-auto w-full max-w-[1080px] space-y-6 px-4 py-6 sm:space-y-7 sm:px-8 sm:py-10',
        className,
      )}
      {...props}
    />
  );
}

export function WorkspacePageHeader({
  icon,
  title,
  description,
  meta,
  actions,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-6 gap-y-4',
        className,
      )}
    >
      <div className="min-w-0 flex-[1_1_340px]">
        <h1 className="flex items-center gap-3 font-display text-[24px] font-semibold leading-tight tracking-tight text-foreground sm:text-[28px]">
          {icon && (
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-accent-subtle text-accent [&>svg]:h-5 [&>svg]:w-5 [&>svg]:text-accent">
              {icon}
            </span>
          )}
          {title}
        </h1>
        {description && (
          <p className="mt-2 max-w-2xl text-sm leading-relaxed [overflow-wrap:anywhere] text-foreground-secondary">{description}</p>
        )}
      </div>
      {(meta || actions) && (
        <div className="flex max-w-full flex-wrap items-center gap-2 sm:justify-end">
          {meta && (
            <div className="text-xs tabular-nums text-foreground-tertiary">{meta}</div>
          )}
          {actions}
        </div>
      )}
    </header>
  );
}

export function WorkspaceSummary({
  className,
  ...props
}: HTMLAttributes<HTMLDListElement>) {
  return (
    <dl
      className={cn(
        'grid overflow-hidden rounded-xl border-x border-y border-border bg-surface shadow-xs',
        className,
      )}
      {...props}
    />
  );
}

const METRIC_TONE = {
  neutral: 'text-foreground',
  accent: 'text-accent-strong',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
} as const;

export function WorkspaceMetric({
  label,
  value,
  detail,
  tone = 'neutral',
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  tone?: keyof typeof METRIC_TONE;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0 px-4 py-4 sm:px-5', className)}>
      <dt className="text-xs font-medium text-foreground-secondary">{label}</dt>
      <dd className={cn('mt-1.5 break-words text-xl font-semibold leading-tight tabular-nums sm:text-2xl', METRIC_TONE[tone])}>
        {value}
      </dd>
      {detail && <dd className="mt-1 text-xs text-foreground-tertiary">{detail}</dd>}
    </div>
  );
}

export function WorkspaceToolbar({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'workspace-toolbar sticky top-0 z-10 border-b border-border-subtle bg-surface/95 pb-3 pt-2 backdrop-blur-md',
        className,
      )}
      {...props}
    />
  );
}

export function WorkspaceState({
  icon,
  title,
  description,
  action,
  className,
  role = 'status',
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
  role?: 'status' | 'alert';
}) {
  return (
    <div
      role={role}
      className={cn(
        'flex min-h-48 flex-col items-center justify-center rounded-xl bg-canvas px-5 py-12 text-center [&>svg]:h-7 [&>svg]:w-7',
        className,
      )}
    >
      {icon}
      <p className={cn('text-base font-semibold text-foreground', icon && 'mt-4')}>{title}</p>
      {description && (
        <p className="mt-1.5 max-w-md text-sm leading-relaxed text-foreground-secondary">{description}</p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
