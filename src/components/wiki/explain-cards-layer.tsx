'use client';

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { resolveBlockStart, type BlockRange } from '@/lib/block-anchor-resolve';
import { useI18n } from '@/components/i18n-provider';
import { ExplainCardView } from './explain-card';
import type { ExplainCard, ExplainCardPatch } from '@/lib/contracts';

/** 每张批注在原文块后拥有稳定的挂载点。锚点失配保留在正文尾部。 */
export function ExplainCardsLayer({
  containerRef,
  inColumn,
  body,
  cards,
  streaming,
  onPatch,
  onRemove,
  onMerge,
  onStop,
  onRetry,
  stoppedId,
  onDetachedChange,
}: {
  containerRef: RefObject<HTMLElement | null>;
  inColumn?: boolean;
  body: string;
  cards: ExplainCard[];
  streaming: { card: ExplainCard; text: string } | null;
  onPatch: (id: string, patch: ExplainCardPatch) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onMerge?: (id: string) => Promise<void>;
  onStop?: () => void;
  onRetry?: (id: string) => Promise<void>;
  stoppedId?: string | null;
  onDetachedChange?: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const hosts = useRef(new Map<string, HTMLElement>());
  const [slots, setSlots] = useState(hosts.current);
  const streamingCard = streaming?.card;
  // 编辑中的卡片可能在另一窗口移动或消失，保留原挂载点直到用户复制并取消编辑。
  const [editing, setEditing] = useState(new Map<string, ExplainCard>());
  const current = useMemo(() => {
    const list = new Map(cards.map((card) => [card.id, card]));
    if (streamingCard) list.set(streamingCard.id, streamingCard);
    return list;
  }, [cards, streamingCard]);
  const allCards = useMemo(
    () => [...current.values(), ...Array.from(editing.values()).filter((card) => !current.has(card.id))],
    [current, editing],
  );

  useEffect(
    () => () => {
      for (const el of hosts.current.values()) el.remove();
      hosts.current = new Map();
    },
    [],
  );

  useEffect(() => {
    // 初次挂载时子组件的 layout effect 早于父级 ref 赋值，在普通 effect 中找正文块。
    const container = containerRef.current;
    if (!container) return;
    const existing = hosts.current;
    if (allCards.length === 0 && existing.size === 0) return;
    const elements = Array.from(container.querySelectorAll<HTMLElement>('[data-md-block-start]'));
    const blocks: BlockRange[] = elements.map((el) => ({
      start: Number(el.dataset.mdBlockStart),
      end: Number(el.dataset.mdBlockEnd),
    }));
    const byStart = new Map(elements.map((el) => [Number(el.dataset.mdBlockStart), el]));
    const next = new Map<string, HTMLElement>();
    for (const card of allCards) {
      const start = resolveBlockStart(body, blocks, card.anchor);
      const block = start === null ? undefined : byStart.get(start);
      const slot = existing.get(card.id) ?? document.createElement('div');
      slot.dataset.explainCardSlot = card.id;
      // 仅移动挂载点，不能因另一张卡开始或完成生成就卸载正在编辑的草稿。
      slot.toggleAttribute('data-detached', !block);
      if (block) {
        let previous = slot.previousElementSibling;
        while (previous?.hasAttribute('data-explain-card-slot')) previous = previous.previousElementSibling;
        if (previous !== block) block.insertAdjacentElement('afterend', slot);
      } else if (slot.parentElement !== container) {
        container.appendChild(slot);
      }
      next.set(card.id, slot);
    }
    for (const [id, slot] of existing) if (!next.has(id)) slot.remove();
    hosts.current = next;
    setSlots(next);
    onDetachedChange?.(
      Array.from(next.entries())
        .filter(([, slot]) => slot.hasAttribute('data-detached'))
        .map(([id]) => id),
    );
  }, [containerRef, inColumn, body, allCards, onDetachedChange]);

  let detached = false;
  return allCards.map((card) => {
    const slot = slots.get(card.id);
    if (!slot) return null;
    const unanchored = slot.hasAttribute('data-detached');
    const showLabel = unanchored && !detached;
    if (unanchored) detached = true;
    return createPortal(
      <>
        {showLabel && (
          <p className="mt-8 border-t border-border pt-4 text-xs text-foreground-secondary">
            {t('explainCard.unanchored')}
          </p>
        )}
        <ExplainCardView
          card={card}
          missing={!current.has(card.id)}
          onEditingChange={(open) =>
            setEditing((drafts) => {
              const next = new Map(drafts);
              if (open) next.set(card.id, card);
              else next.delete(card.id);
              return next;
            })
          }
          streamingText={streaming?.card.id === card.id ? streaming.text : undefined}
          stopped={stoppedId === card.id}
          onStop={onStop}
          onRetry={onRetry}
          onPatch={onPatch}
          onRemove={onRemove}
          onMerge={onMerge}
        />
      </>,
      slot,
      card.id,
    );
  });
}
