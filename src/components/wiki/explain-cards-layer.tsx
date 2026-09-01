'use client';

import { useEffect, useMemo, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { resolveCardBlockStart, type BlockRange } from '@/lib/explain-card-anchor';
import { useI18n } from '@/components/i18n-provider';
import { ExplainCardView } from './explain-card';
import type { ExplainCard } from '@/lib/contracts';

/**
 * 深入解释卡片层（P2）：把每张卡片 portal 到其锚点块（`data-md-block-start`）
 * 之后的占位元素里；锚点失配的卡片降级到正文尾部「未锚定」区（spec C2，不静默丢失）。
 * 流式生成中的新卡片跟随其锚点块实时渲染。
 */
export function ExplainCardsLayer({
  containerRef,
  body,
  cards,
  streaming,
  onPatch,
  onRemove,
  onMerge,
}: {
  containerRef: RefObject<HTMLElement | null>;
  body: string;
  cards: ExplainCard[];
  streaming: { card: ExplainCard; text: string } | null;
  onPatch: (id: string, patch: { contentMd?: string; collapsed?: boolean }) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onMerge?: (id: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [slots, setSlots] = useState<Map<string, HTMLElement>>(new Map());
  const [unanchoredHost, setUnanchoredHost] = useState<HTMLElement | null>(null);

  const allCards = useMemo(() => {
    const list = [...cards];
    if (streaming && !list.some((c) => c.id === streaming.card.id)) list.push(streaming.card);
    return list;
  }, [cards, streaming]);

  // DOM 副作用：为每张卡片在其锚点块后创建占位元素；卡片/正文变化时重建。
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const blockEls = Array.from(container.querySelectorAll<HTMLElement>('[data-md-block-start]'));
    const blocks: BlockRange[] = blockEls.map((el) => ({
      start: Number(el.dataset.mdBlockStart),
      end: Number(el.dataset.mdBlockEnd),
    }));
    const elByStart = new Map(blockEls.map((el) => [Number(el.dataset.mdBlockStart), el]));

    const nextSlots = new Map<string, HTMLElement>();
    const created: HTMLElement[] = [];
    let unanchored: HTMLElement | null = null;

    for (const card of allCards) {
      const blockStart = resolveCardBlockStart(body, blocks, card.anchor);
      const blockEl = blockStart !== null ? elByStart.get(blockStart) : undefined;
      if (blockEl) {
        const slot = document.createElement('div');
        slot.dataset.explainCardSlot = card.id;
        blockEl.insertAdjacentElement('afterend', slot);
        nextSlots.set(card.id, slot);
        created.push(slot);
      } else {
        if (!unanchored) {
          unanchored = document.createElement('div');
          unanchored.dataset.explainCardSlot = 'unanchored';
          container.appendChild(unanchored);
          created.push(unanchored);
        }
        nextSlots.set(card.id, unanchored);
      }
    }

    setSlots(nextSlots);
    setUnanchoredHost(unanchored);
    return () => {
      for (const el of created) el.remove();
      setSlots(new Map());
      setUnanchoredHost(null);
    };
    // body 变化 = 正文重渲染（块元素全换），必须重建占位。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, body, allCards.map((c) => c.id).join(','), streaming?.card.id]);

  const unanchoredCards = allCards.filter((c) => slots.get(c.id) === unanchoredHost && unanchoredHost);

  return (
    <>
      {allCards.map((card) => {
        const slot = slots.get(card.id);
        if (!slot || (unanchoredHost && slot === unanchoredHost)) return null;
        return createPortal(
          <ExplainCardView
            key={card.id}
            card={card}
            streamingText={streaming?.card.id === card.id ? streaming.text : undefined}
            onPatch={onPatch}
            onRemove={onRemove}
            onMerge={onMerge}
          />,
          slot,
          card.id,
        );
      })}
      {unanchoredHost && unanchoredCards.length > 0 &&
        createPortal(
          <div className="mt-8 border-t border-border pt-4">
            <p className="mb-2 text-xs text-foreground-secondary">{t('explainCard.unanchored')}</p>
            {unanchoredCards.map((card) => (
              <ExplainCardView
                key={card.id}
                card={card}
                streamingText={streaming?.card.id === card.id ? streaming.text : undefined}
                onPatch={onPatch}
                onRemove={onRemove}
                onMerge={onMerge}
              />
            ))}
          </div>,
          unanchoredHost,
        )}
    </>
  );
}
