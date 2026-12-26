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
