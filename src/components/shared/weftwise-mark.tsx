import { cn } from '@/lib/cn';

interface WeftwiseMarkProps {
  size?: number;
  className?: string;
}

/** 朱红色带分两段绘制，在靛蓝色带后方穿入、前方穿出。 */
export function WeftwiseMark({ size = 24, className }: WeftwiseMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 1120 1120"
      aria-hidden
      className={cn('shrink-0', className)}
    >
      <g transform="translate(60 260) scale(1)">
        <path
          fill="rgb(var(--brand-weft))"
          d="M235 407 316 207 Q361 96 448 96 H593 L499 286 330 515 242 464Z"
        />
        <path
          fill="rgb(var(--brand-warp))"
          d="M0 0H158L250 355C265 413 283 455 325 455C364 455 382 420 404 369L467 219C500 141 531 96 593 96C651 96 677 134 703 201L765 361Q783 408 814 432L772 537 616 497 545 259 488 397 482 412C438 521 392 600 279 600C171 600 118 532 88 416Z"
        />
        <path
          fill="rgb(var(--brand-weft))"
          d="M545 259 600 390C619 436 642 463 678 463C716 463 739 428 754 373L842 0H1000L905 414C878 530 809 600 693 600C591 600 534 535 501 441L488 397Z"
        />
      </g>
    </svg>
  );
}
