import React, { createContext, useContext, useRef, useEffect, useState } from 'react';
import * as shapes from './icons.generated';
export const scaleFactor = () => Number(document.documentElement.style.getPropertyValue('--scale')) || 1;
export const Ctx = createContext(null);
export const useDesk = () => useContext(Ctx);
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
export const cx = (...args) => args.filter(Boolean).join(' ');
export function I({ n, s = 17, ...props }) {
  const Icon = shapes[n];
  return Icon ? <Icon size={s} strokeWidth={1.75} aria-hidden="true" {...props} /> : null;
}
export function B({ i, label, children, className = '', size, active, ...props }) {
  return (
    <button
      type="button"
      className={cx('btn', !children && 'icon', active && 'active', className)}
      title={label}
      aria-label={label}
      {...props}
    >
      {i && <I n={i} s={size} />}
      {children}
    </button>
  );
}
export function Ring({ n = 0, size = 15 }) {
  return n >= 100 ? (
    <I n="CircleCheck" s={size} className="done" />
  ) : (
    <svg width={size} height={size} viewBox="0 0 18 18" className="ring" aria-label={n + '%'}>
      <circle cx="9" cy="9" r="7" fill="none" stroke="var(--line2)" strokeWidth="1.5" />
      {n > 0 && (
        <circle
          pathLength="100"
          transform="rotate(-90 9 9)"
          cx="9"
          cy="9"
          r="7"
          stroke="var(--accent)"
          strokeWidth="2.5"
          fill="none"
          strokeDasharray={n + ' 100'}
        />
      )}
    </svg>
  );
}
export function Mark() {
  return (
    <svg width="30" height="30" viewBox="0 0 1120 1120" aria-hidden>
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
export function Tabs({ items, value, set, label = '视图', className = '' }) {
  return (
    <div className={'tabs ' + className} role="group" aria-label={label}>
      {items.map((x, i) => (
        <B key={i} active={i === value} aria-pressed={i === value} onClick={() => set(i)}>
          {x}
        </B>
      ))}
    </div>
  );
}
export function Modal({ children, title, cls = '', close }) {
  const { patch } = useDesk(),
    ref = useRef();
  const hide = close || (() => patch({ modal: '' }));
  useEffect(() => {
    const d = ref.current;
    d.showModal();
    d.querySelector('[data-focus]')?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={cls}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        hide();
      }}
      onClick={(e) => {
        if (e.target === ref.current) hide();
      }}
    >
      <div className="dialog-body">
        {title && (
          <div className="bar modal-title">
            <strong>{title}</strong>
            <B label="关闭" i="X" onClick={hide} />
          </div>
        )}
        {children}
      </div>
    </dialog>
  );
}
export function Empty({
  title = '从第一份资料开始',
  hint = '添加文章、书籍或网页，织识将为你连接其中的知识。',
  action,
}) {
  const { go } = useDesk();
  return (
    <div className="empty">
      <svg width="158" height="110" viewBox="0 0 158 110">
        <g fill="none" stroke="var(--softInk)" strokeWidth="1.5">
          <path d="M12 65Q53 72 58 31T132 71M29 28Q49 22 77 58T144 30" />
          <path fill="var(--soft)" d="M42 57L79 36L117 57L79 79Z" />
          <path fill="var(--panel)" d="M42 48L79 27L117 48L79 70Z" />
          <path d="M63 46L81 36M69 50L88 40M75 54L86 48" />
        </g>
        {[
          [12, 65],
          [29, 28],
          [144, 30],
          [132, 71],
        ].map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="4" fill="var(--accent)" />
        ))}
      </svg>
      <h2>{title}</h2>
      <p>{hint}</p>
      {action || (
        <B className="primary" i="Plus" onClick={() => go('ingest')}>
          添加资料
        </B>
      )}
    </div>
  );
}
export function useDrag() {
  const end = useRef(null);
  useEffect(() => () => end.current?.(), []);
  return (event, change, finish) => {
    if (event.button !== 0) return;
    event.preventDefault();
    end.current?.();
    const x = event.clientX,
      y = event.clientY,
      el = event.currentTarget,
      id = event.pointerId;
    el.setPointerCapture?.(id);
    document.body.classList.add('dragging');
    const move = (e) => {
      if (e.pointerId === id) change((e.clientX - x) / scaleFactor(), (e.clientY - y) / scaleFactor());
    };
    const stop = () => {
      document.body.classList.remove('dragging');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('lostpointercapture', stop);
      window.removeEventListener('blur', stop);
      end.current = null;
      finish?.();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', stop);
    window.addEventListener('blur', stop);
    end.current = stop;
  };
}
export function Splitter({ label, value, min, max, reset, set, sign = 1 }) {
  const drag = useDrag(),
    step = max <= 100 ? 2 : 12;
  return (
    <div
      role="separator"
      tabIndex="0"
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-label={label}
      title={label + ' · 双击复位'}
      className="splitter"
      onDoubleClick={() => set(reset)}
      onKeyDown={(e) => {
        const v = { Home: min, End: max, ArrowLeft: value - sign * step, ArrowRight: value + sign * step }[
          e.key
        ];
        if (v != null) {
          e.preventDefault();
          set(clamp(v, min, max));
        }
      }}
      onPointerDown={(e) => {
        const unit = max <= 100 ? 100 / e.currentTarget.parentElement.clientWidth : 1;
        drag(e, (dx) => set(clamp(Math.round(value + sign * dx * unit), min, max)));
      }}
    />
  );
}
export function copy(text, toast) {
  if (!navigator.clipboard) {
    toast('请手动复制');
    return;
  }
  navigator.clipboard.writeText(text).then(
    () => toast('已复制到剪贴板'),
    () => toast('浏览器未允许复制'),
  );
}
export const initialTasks = [
  { title: 'Attention Is All You Need', step: 5, type: '采集', info: '新增 3 篇 · 更新 2 篇', id: 3 },
  { title: '理解 Transformer 的直观笔记', step: 5, type: '采集', info: '新增 2 篇', id: 6 },
  { title: '多头注意力 · 示意图', step: -1, type: '配图', info: '生成超时，可重试', id: 5 },
];
