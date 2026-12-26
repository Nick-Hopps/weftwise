// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PanelResizer } from '../panel-resizer';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('当前布局已限制宽度时，首次拖到上限仍提交读者主动选择的宽度', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  const change = vi.fn();
  const view = render(<PanelResizer side="right" label="resize" active width={320} defaultWidth={304}
    min={280} max={320} onChange={change} onDrag={vi.fn()} />);
  fireEvent.pointerDown(view.getByRole('separator'), { button: 0, clientX: 720 });
  fireEvent.pointerMove(window, { clientX: 690 });
  fireEvent.pointerMove(window, { clientX: 680 });
  fireEvent.pointerUp(window);
  expect(change.mock.calls).toEqual([[320]]);
});

it.each(['pointerup', 'pointercancel', 'lostpointercapture', 'blur', 'unmount'])('捕获只影响手柄，%s 释放样式和监听', end => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  const change = vi.fn();
  const drag = vi.fn();
  const view = render(<PanelResizer side="left" label="resize" active width={240} defaultWidth={240}
    min={160} max={320} onChange={change} onDrag={drag} />);
  const handle = view.getByRole('separator');
  handle.style.cursor = 'auto';
  handle.style.userSelect = 'text';
  let captured = false;
  handle.setPointerCapture = vi.fn(() => { captured = true; });
  handle.hasPointerCapture = () => captured;
  handle.releasePointerCapture = vi.fn(() => { captured = false; });
  const pointer = (type: string, pointerId = 9) =>
    fireEvent(handle, Object.assign(new MouseEvent(type, { bubbles: true, clientX: 240 }), { pointerId }));
  pointer('pointerdown');
  expect(handle.setPointerCapture).toHaveBeenCalledWith(9);
  expect(handle.style.cursor).toBe('col-resize');
  expect(handle.style.userSelect).toBe('none');
  expect(document.body.style.cursor).toBe('');
  expect(document.body.style.userSelect).toBe('');
  pointer('lostpointercapture', 8);
  expect(drag.mock.calls).toEqual([[true]]);
  if (end === 'unmount') view.unmount();
  else if (end === 'blur') fireEvent(window, new Event('blur'));
  else {
    if (end === 'lostpointercapture') captured = false;
    pointer(end);
  }
  expect(captured).toBe(false);
  expect(handle.releasePointerCapture).toHaveBeenCalledTimes(end === 'lostpointercapture' ? 0 : 1);
  expect(handle.style.cursor).toBe('auto');
  expect(handle.style.userSelect).toBe('text');
  fireEvent(window, Object.assign(new MouseEvent('pointermove', { clientX: 260 }), { pointerId: 9 }));
  expect(change).not.toHaveBeenCalled();
  expect(drag.mock.calls).toEqual([[true], [false]]);
});

it('指针已离开导致捕获失败时仍可在窗口上完成拖动', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  const change = vi.fn();
  const view = render(<PanelResizer side="left" label="resize" active width={240} defaultWidth={240}
    min={160} max={320} onChange={change} onDrag={vi.fn()} />);
  const handle = view.getByRole('separator');
  handle.setPointerCapture = () => { throw new DOMException('', 'NotFoundError'); };
  fireEvent.pointerDown(handle, { button: 0, clientX: 240 });
  expect(document.body.style.userSelect).toBe('none');
  fireEvent.pointerMove(window, { clientX: 260 });
  fireEvent.pointerUp(window);
  expect(change.mock.calls).toEqual([[260]]);
  expect(document.body.style.userSelect).toBe('');
});

it('第二根指针接手时先完成旧手势，再禁用过渡动画', () => {
  const drag = vi.fn();
  const view = render(<PanelResizer side="left" label="resize" active width={240} defaultWidth={240}
    min={160} max={320} onChange={vi.fn()} onDrag={drag} />);
  const handle = view.getByRole('separator');
  const pointer = (type: string, pointerId: number) =>
    fireEvent(handle, Object.assign(new MouseEvent(type, { bubbles: true, clientX: 240 }), { pointerId }));
  pointer('pointerdown', 1);
  pointer('pointerdown', 2);
  pointer('pointerup', 1);
  expect(drag.mock.calls).toEqual([[true], [false], [true]]);
  pointer('pointerup', 2);
  expect(drag.mock.calls).toEqual([[true], [false], [true], [false]]);
});

it.each(['pointerup', 'pointercancel', 'blur'])('首个移动立即生效，帧内只保留最后宽度，%s 完成更新和清理', end => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  let draw!: FrameRequestCallback;
  vi.stubGlobal('requestAnimationFrame', (next: FrameRequestCallback) => { draw = next; return 7; });
  const cancel = vi.fn();
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const change = vi.fn();
  const drag = vi.fn();
  const view = render(<PanelResizer side="left" label="resize" active width={240} defaultWidth={240}
    min={160} max={320} onChange={change} onDrag={drag} />);
  const handle = view.getByRole('separator');
  fireEvent.pointerDown(handle, { button: 0, clientX: 240 });
  const move = (clientX: number) => fireEvent.pointerMove(window, { clientX });
  move(260);
  expect(change).toHaveBeenCalledWith(260);
  move(270);
  move(290);
  expect(change).toHaveBeenCalledOnce();
  draw(16);
  expect(change.mock.calls).toEqual([[260], [290]]);
  move(290);
  move(340);
  move(410);
  fireEvent(window, new Event(end));
  expect(change.mock.calls).toEqual([[260], [290], [320]]);
  expect(cancel).toHaveBeenCalledWith(7);
  expect(drag.mock.calls).toEqual([[true], [false]]);
  move(175);
  expect(change).toHaveBeenCalledTimes(3);
  expect(document.body.style.cursor).toBe('');
});
