'use client';

import { useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import type { Core, NodeSingular } from 'cytoscape';
import { ArrowUpRight, ChevronRight, Search, Waypoints, X } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { withSubjectParam } from '@/lib/subject-nav';
import { IconButton } from '@/components/ui/icon-button';

function focusNode(cy: Core, node: NodeSingular) {
  if (cy.destroyed() || node.removed()) return;
  cy.zoom(Math.min(cy.maxZoom(), Math.max(cy.zoom(), 1.45)));
  cy.center(node);
  node.emit('tap');
}

interface Props {
  cy: Core;
  selected: string | null;
  subjectSlug: string;
  mastery: boolean;
  onClose: () => void;
}

/** 本地按当前图中实际存在的节点检索。选择节点只聚焦，显式打开才离开地图。 */
export function GraphNavigator({ cy, selected, subjectSlug, mastery, onClose }: Props) {
  const { t } = useI18n();
  const nodes = useMemo(() => cy.nodes().toArray(), [cy]);
  const current = nodes.find((n) => n.id() === selected);
  const links = useMemo(() => current?.neighborhood().nodes().toArray() ?? [], [current]);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [shown, setShown] = useState(false);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => {
    const needle = query.trim().normalize('NFKC').toLowerCase();
    return nodes.filter((n) =>
      [n.data('label'), n.id()].some((s) => String(s).normalize('NFKC').toLowerCase().includes(needle)),
    );
  }, [nodes, query]);
  const name = (n: NodeSingular) =>
    n.data('duplicateLabel') ? `${n.data('label')} · ${n.id()}` : n.data('label');
  const choose = (n: NodeSingular) => {
    setShown(false);
    setQuery('');
    setActive(0);
    // 让开屏幕查看选中节点。没有软键盘时仍可用键盘继续查找。
    if (document.documentElement.dataset.viewportReduced) input.current?.blur();
    focusNode(cy, n);
  };
  const title = (n: NodeSingular) => (
    <>
      <span className="block truncate">{n.data('label')}</span>
      {n.data('duplicateLabel') && (
        <small className="block truncate text-foreground-tertiary">{n.id()}</small>
      )}
    </>
  );
  return (
    <>
      <div className="node-search relative m-3 shrink-0 sm:m-4">
        <div className="flex h-10 items-center gap-2 rounded-lg border border-border bg-canvas pl-3 pr-1 focus-within:border-accent">
          <Search aria-hidden className="h-4 w-4 shrink-0 text-foreground-tertiary" />
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-label={t('graph.find')}
            placeholder={t('graph.find')}
            aria-expanded={shown}
            aria-controls={id}
            aria-autocomplete="list"
            aria-activedescendant={shown && matches[active] ? id + '-' + active : undefined}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-foreground-tertiary"
            value={query}
            onFocus={() => setShown(true)}
            onClick={() => setShown(true)}
            onBlur={() => setShown(false)}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
              setShown(true);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape' && (shown || query)) {
                e.preventDefault();
                e.stopPropagation();
                setQuery('');
                setShown(false);
                setActive(0);
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const next = shown
                  ? Math.max(0, Math.min(matches.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)))
                  : 0;
                setShown(true);
                setActive(next);
                document.getElementById(id + '-' + next)?.scrollIntoView?.({ block: 'nearest' });
              } else if (e.key === 'Enter' && shown && matches[active]) {
                e.preventDefault();
                choose(matches[active]);
              }
            }}
          />
          {query && (
            <IconButton
              size="sm"
              aria-label={t('graph.clearFind')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setQuery('');
                setActive(0);
                input.current?.focus();
                setShown(true);
              }}
            >
              <X />
            </IconButton>
          )}
        </div>
        {shown && (
          <div
            id={id}
            role="listbox"
            className="node-results absolute inset-x-0 z-20 max-h-[min(45dvh,380px)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-1.5 shadow-lg"
          >
            {!matches.length && (
              <p role="status" className="px-3 py-5 text-center text-sm text-foreground-tertiary">
                {t('graph.noNodes')}
              </p>
            )}
            {matches.map((node, index) => (
              <div
                key={node.id()}
                id={id + '-' + index}
                role="option"
                aria-selected={active === index}
                title={name(node)}
                className="cursor-pointer rounded-md px-3 py-2.5 text-sm aria-selected:bg-accent-subtle aria-selected:text-accent-strong"
                onMouseMove={() => setActive(index)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(node)}
              >
                {title(node)}
              </div>
            ))}
          </div>
        )}
      </div>
      {!mastery && current && (
        <section
          key={current.id()}
          aria-label={t('explore.preview')}
          aria-live="polite"
          className="min-h-0 overflow-auto overscroll-contain px-5 pb-4"
        >
          <div className="mb-1 flex items-center justify-between gap-3">
            <span className="truncate text-xs font-medium text-accent-strong">
              {current.data('tags')?.[0] || t('explore.preview')}
            </span>
            <Link
              href={withSubjectParam('/wiki/' + current.id(), subjectSlug)}
              aria-label={t('graph.mastery.openPage')}
              title={t('graph.mastery.openPage')}
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) onClose();
              }}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-link hover:bg-accent-subtle focus-ring"
            >
              <ArrowUpRight aria-hidden className="h-4 w-4" />
            </Link>
          </div>
          <h3 className="text-lg font-semibold [overflow-wrap:anywhere]">{current.data('label')}</h3>
          {current.data('duplicateLabel') && (
            <p className="mt-0.5 text-xs text-foreground-tertiary [overflow-wrap:anywhere]">{current.id()}</p>
          )}
          {!!current.data('summary') && (
            <p className="mt-2 text-sm leading-6 text-foreground-secondary [overflow-wrap:anywhere]">
              {current.data('summary')}
            </p>
          )}
          <h4 className="mb-1 mt-4 flex items-center gap-2 border-t border-border-subtle pt-4 text-xs font-medium text-foreground-secondary">
            {t('explore.connected')}
            <span>{links.length}</span>
          </h4>
          {links.map((n) => (
            <button
              type="button"
              key={n.id()}
              title={name(n)}
              aria-label={t('explore.focus', { name: name(n) })}
              className="flex min-h-10 w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-sm hover:bg-subtle focus-ring"
              onClick={() => choose(n)}
            >
              <Waypoints aria-hidden className="h-4 w-4 shrink-0 text-accent" />
              <span className="min-w-0 flex-1">{title(n)}</span>
              <ChevronRight aria-hidden className="h-3.5 w-3.5 text-foreground-tertiary" />
            </button>
          ))}
          {!links.length && <p className="py-2 text-sm text-foreground-tertiary">{t('explore.island')}</p>}
        </section>
      )}
    </>
  );
}
