'use client';

import type { KeyboardEvent } from 'react';
import { useI18n } from '@/components/i18n-provider';
import { FilterInput } from '@/components/ui/filter-input';
import { isImeComposing } from '@/lib/keyboard';
import type { CategoryId, SettingsCategory } from './settings-categories';

export function SettingsNav({
  items,
  active,
  onSelect,
  query,
  onSearch,
  dirty,
}: {
  items: SettingsCategory[];
  active?: CategoryId;
  onSelect: (id: CategoryId) => void;
  query: string;
  onSearch: (q: string) => void;
  dirty: ReadonlySet<CategoryId>;
}) {
  const { t } = useI18n();
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (isImeComposing(event) || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const positions: Record<string, number> = {
      Home: 0,
      End: items.length - 1,
      ArrowDown: index + 1,
      ArrowRight: index + 1,
      ArrowLeft: index - 1,
      ArrowUp: index - 1,
    };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    const next = (positions[event.key] + items.length) % items.length;
    onSelect(items[next].id);
    event.currentTarget.closest('ul')?.querySelectorAll('button')[next]?.focus();
  }
  return (
    <nav className="settings-nav" aria-label={t('settings.categories.label')}>
      <FilterInput initialFocus label={t('settings.search')} value={query} onChange={onSearch} />
      <ul>
        {items.map(({ id, icon: Icon, label }, i) => (
          <li key={id}>
            <button
              type="button"
              className="focus-ring"
              aria-current={id === active ? 'page' : undefined}
              onClick={() => onSelect(id)}
              onKeyDown={(event) => move(event, i)}
            >
              <Icon size={16} strokeWidth={1.8} aria-hidden />
              <span>{label}</span>
              {dirty.has(id) && (
                <i
                  title={t('settings.unsaved')}
                  aria-hidden
                  className="ml-auto h-1.5 w-1.5 rounded-full bg-warning"
                />
              )}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
