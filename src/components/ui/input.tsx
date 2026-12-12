'use client';

import { forwardRef } from 'react';
import { cn } from '@/lib/cn';

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cn(
        'h-10 w-full rounded-lg px-3 py-2 text-base sm:text-sm',
        'bg-input-bg text-foreground placeholder:text-input-placeholder',
        'border border-input-border',
        'transition-colors duration-fast ease-standard',
        'hover:border-border-strong',
        'focus:outline-none focus:border-accent focus:ring-2 focus:ring-focus-ring/30',
        'disabled:opacity-50 disabled:cursor-not-allowed',
        className,
      )}
      {...props}
    />
  );
});

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>;

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, rows = 3, ...props },
  ref,
) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      className={cn(
        'w-full rounded-lg px-3 py-2.5 text-base leading-relaxed sm:text-sm',
        'bg-input-bg text-foreground placeholder:text-input-placeholder',
        'border border-input-border',
        'transition-colors duration-fast ease-standard',
        'hover:border-border-strong',
        'focus:outline-none focus:border-accent focus:ring-2 focus:ring-focus-ring/30',
        'disabled:opacity-50 disabled:cursor-not-allowed',
        'resize-y',
        className,
      )}
      {...props}
    />
  );
});
