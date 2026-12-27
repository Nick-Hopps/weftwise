'use client';

import { Search, X } from 'lucide-react';
import { useRef } from 'react';
import { cn } from '@/lib/cn';
import { Input } from './input';
import { IconButton } from './icon-button';
import { useI18n } from '@/components/i18n-provider';

export function FilterInput({
  label,
  placeholder = label,
  initialFocus,
  value,
  onChange,
  onBlur,
  className,
}: {
  label: string;
  placeholder?: string;
  initialFocus?: boolean;
  value: string;
  onChange: (text: string) => void;
  onBlur?: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const { t } = useI18n();
  return (
    <div className={cn('filter-input relative min-w-0', className)}>
      <Search
        aria-hidden
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-foreground-tertiary"
      />
      <Input
        ref={ref}
        data-initial-focus={initialFocus || undefined}
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onBlur={onBlur}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 pl-9 pr-8 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <IconButton
          aria-label={t('filters.clear')}
          size="sm"
          className="absolute right-1 top-1"
          onClick={() => {
            onChange('');
            ref.current?.focus();
          }}
        >
          <X aria-hidden />
        </IconButton>
      )}
    </div>
  );
}
