'use client';

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { resolveBlockStart, type BlockRange } from '@/lib/block-anchor-resolve';
import { useI18n } from '@/components/i18n-provider';
import { ExplainCardView } from './explain-card';
import type { ExplainCard } from '@/lib/contracts';

/** 每张批注在原文块后拥有稳定的挂载点。锚点失配保留在正文尾部。 */
export function ExplainCardsLayer({
  containerRef,
  body,
  cards,
  streaming,
  onPatch,
  onRemove,
  onMerge,
  onStop,
  onRetry,
  stoppedId,
}: {
  containerRef: RefObject<HTMLElement | null>;
  body: string;
  cards: ExplainCard[];
  streaming: { card: ExplainCard; text: string } | null;
  onPatch: (id: string, patch: { contentMd?: string; collapsed?: boolean }) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onMerge?: (id: string) => Promise<void>;
  onStop?: () => void;
  onRetry?: (id: string) => Promise<void>;
  stoppedId?: string | null;
}) {
  const { t } = useI18n();
  const hosts = useRef(new Map<string, HTMLElement>());
  const [slots, setSlots] = useState(hosts.current);
  const streamingCard = streaming?.card;
  const allCards = useMemo(() => {
    const list = new Map(cards.map((card) => [card.id, card]));
    if (streamingCard) list.set(streamingCard.id, streamingCard);
    return Array.from(list.values());
  }, [cards, streamingCard]);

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
  }, [containerRef, body, allCards]);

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
