// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useMobileViewport } from '../use-mobile-viewport';

const root = document.documentElement;
const size = () => root.style.getPropertyValue('--visible-height');
const offset = () => root.style.getPropertyValue('--visible-top');

function setup() {
  const viewport = Object.assign(new EventTarget(), { height: 780, offsetTop: 0, scale: 1 });
  vi.stubGlobal('innerHeight', 780);
  vi.stubGlobal('visualViewport', viewport);
  vi.useFakeTimers();
  const hook = renderHook((active) => useMobileViewport(active), { initialProps: true });
  return { viewport, ...hook };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('仅在可见高度变小时适应实际可见区域，合并同帧的键盘动画和上移通知', () => {
  const { viewport } = setup();
  expect(size()).toBe('');
  viewport.height = 630;
  viewport.dispatchEvent(new Event('resize'));
  viewport.height = 470.3;
  viewport.offsetTop = 245;
  viewport.dispatchEvent(new Event('scroll'));
  expect(size()).toBe('');
  vi.advanceTimersByTime(20);
  expect([offset(), size()]).toEqual(['245px', '470.3px']);
  expect(root.dataset.viewportReduced).toBe('overlay');
  viewport.offsetTop = -3;
  viewport.dispatchEvent(new Event('scroll'));
  vi.advanceTimersByTime(20);
  expect(offset()).toBe('0px');
  viewport.height = 779.99;
  window.dispatchEvent(new Event('resize'));
  vi.advanceTimersByTime(20);
  expect([offset(), size(), root.dataset.viewportReduced]).toEqual(['', '', undefined]);
});

it('编辑页可缩短工作台，弹层输入保持其背后的阅读视口，双指放大交给浏览器', () => {
  const { viewport } = setup();
  const main = document.createElement('main');
  main.id = 'main-content';
  const editor = document.createElement('textarea');
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  const field = document.createElement('input');
  dialog.append(field);
  main.append(editor, dialog);
  document.body.append(main);
  try {
    editor.focus();
    viewport.height = 360;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(20);
    expect(root.dataset.viewportReduced).toBe('inline');
    field.focus();
    vi.advanceTimersByTime(20);
    expect(root.dataset.viewportReduced).toBe('overlay');
    viewport.scale = 1.8;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(20);
    expect([offset(), size(), root.dataset.viewportReduced]).toEqual(['', '', undefined]);
  } finally {
    main.remove();
  }
});

it('提纲弹窗先滚动内部正文，短屏改为整窗滚动后重新定位，手动回看不拉回', () => {
  const { viewport } = setup();
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.className = 'form-dialog';
  const body = document.createElement('div');
  body.className = 'overflow-y-auto';
  const field = document.createElement('textarea');
  field.value = '多行提纲';
  dialog.append(body);
  body.append(field);
  document.body.append(dialog);
  let scrollable = true;
  Object.defineProperties(body, {
    scrollHeight: { value: 520 }, clientHeight: { get: () => scrollable ? 340 : 520 },
  });
  dialog.getBoundingClientRect = () => new DOMRect(0, 6, 340, viewport.height - 12);
  body.getBoundingClientRect = () => new DOMRect(0, 56 - dialog.scrollTop, 340, body.clientHeight);
  field.getBoundingClientRect = () => new DOMRect(8, 184 - body.scrollTop - dialog.scrollTop, 320, 278);
  const resize = (height: number) => {
    viewport.height = height;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(350);
  };
  try {
    field.focus();
    resize(472);
    expect(body.scrollTop).toBe(74);
    expect(dialog.scrollTop).toBe(0);
    body.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(350);
    expect(body.scrollTop).toBe(0);
    scrollable = false;
    resize(380);
    expect(body.scrollTop).toBe(0);
    expect(dialog.scrollTop).toBe(96);
    dialog.scrollTop = 0;
    scrollable = true;
    resize(780);
    expect(body.scrollTop).toBe(74);
  } finally {
    dialog.remove();
  }
});

it.each(['settings-panel', 'form-dialog'])('键盘挤压 %s 后露出焦点，不带动正文或打断手动滚动', (name) => {
  const { viewport } = setup();
  const main = document.createElement('main');
  main.id = 'main-content';
  const panel = document.createElement('div');
  panel.className = name;
  panel.setAttribute('role', 'dialog');
  const field = document.createElement('input');
  panel.append(field);
  main.append(panel);
  document.body.append(main);
  main.scrollTop = 42;
  panel.getBoundingClientRect = () => new DOMRect(0, 6, 300, 108);
  field.getBoundingClientRect = () => new DOMRect(12, 136, 276, 38);
  try {
    field.focus();
    viewport.height = 120;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(50);
    expect(root.dataset.viewportReduced).toBe('overlay');
    expect(panel.scrollTop).toBe(68);
    panel.scrollTop = 220;
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(50);
    expect(panel.scrollTop).toBe(220);
    expect(main.scrollTop).toBe(42);
  } finally {
    main.remove();
  }
});

it('横竖屏切换和卸载时取消迟到的帧，旧监听不能写回桌面样式', () => {
  const { viewport, rerender, unmount } = setup();
  viewport.height = 391;
  viewport.dispatchEvent(new Event('resize'));
  rerender(false);
  vi.advanceTimersByTime(20);
  expect(size()).toBe('');
  rerender(true);
  expect(size()).toBe('391px');
  unmount();
  viewport.dispatchEvent(new Event('resize'));
  vi.advanceTimersByTime(20);
  expect([offset(), size(), root.dataset.viewportReduced]).toEqual(['', '', undefined]);
});

it('没有 VisualViewport 时完全交给 CSS', () => {
  vi.stubGlobal('visualViewport', null);
  renderHook(() => useMobileViewport(true));
  expect(size()).toBe('');
});

it('主题选择按键盘上方的可见高度切换布局，恢复、缩放和卸载不遗留短屏标记', () => {
  const { viewport, unmount } = setup();
  const resize = (height: number, scale = 1) => {
    Object.assign(viewport, { height, scale });
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(30);
    return root.hasAttribute('data-viewport-short');
  };
  expect(resize(52)).toBe(true);
  expect(resize(184)).toBe(false);
  expect(resize(183)).toBe(true);
  expect(resize(74, 1.5)).toBe(false);
  expect(resize(106)).toBe(true);
  expect(resize(780)).toBe(false);
  expect(resize(120)).toBe(true);
  unmount();
  expect(root.hasAttribute('data-viewport-short')).toBe(false);
});

it.each(['settings-nav', 'chat-pending'])('%s 在键盘收回前保留按钮布局，切换输入区或退出移动模式时释放', (name) => {
  const { viewport, rerender } = setup();
  const panel = document.createElement('div');
  panel.className = name;
  const field = document.createElement(name === 'settings-nav' ? 'input' : 'textarea');
  const other = document.createElement('textarea');
  const button = document.createElement('button');
  panel.append(field, button);
  document.body.append(panel, other);
  const edit = () => {
    field.focus();
    viewport.height = 110;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(50);
    expect(panel.hasAttribute('data-keyboard-editing')).toBe(true);
  };
  try {
    edit();
    field.blur();
    vi.advanceTimersByTime(50);
    expect(panel.hasAttribute('data-keyboard-editing')).toBe(true);
    button.focus();
    vi.advanceTimersByTime(50);
    expect(panel.hasAttribute('data-keyboard-editing')).toBe(true);
    // 面板恢复时会主动退出键盘布局，同一帧又回到原输入区时要重新接管。
    panel.removeAttribute('data-keyboard-editing');
    edit();
    other.focus();
    vi.advanceTimersByTime(50);
    expect(panel.hasAttribute('data-keyboard-editing')).toBe(false);
    edit();
    viewport.height = 780;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(50);
    expect(panel.hasAttribute('data-keyboard-editing')).toBe(false);
    edit();
    rerender(false);
    expect(panel.hasAttribute('data-keyboard-editing')).toBe(false);
  } finally {
    panel.remove();
    other.remove();
  }
});

it('键盘遮住采集或筛选框时只滚动主栏，平移视口和主动滚动不会被拉回', () => {
  const { viewport } = setup();
  const main = document.createElement('main');
  main.id = 'main-content';
  const input = document.createElement('input');
  main.append(input);
  document.body.append(main);
  main.getBoundingClientRect = () => new DOMRect(0, 72, 360, 120);
  input.getBoundingClientRect = () => new DOMRect(16, 258 - main.scrollTop, 240, 44);
  try {
    input.focus();
    viewport.height = 120;
    viewport.offsetTop = 72;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(50);
    expect(input.getBoundingClientRect().bottom).toBeLessThanOrEqual(192);
    expect(input.getBoundingClientRect().top).toBeGreaterThanOrEqual(72);
    main.scrollTop = 20;
    viewport.offsetTop = 65;
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(50);
    expect(main.scrollTop).toBe(20);
    viewport.height = 86;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(17);
    input.blur();
    vi.advanceTimersByTime(50);
    expect(main.scrollTop).toBe(20);
  } finally {
    main.remove();
  }
});

it('横屏 Safari 同时缩短窗口并移动页面时，保留完整位移和输入行', () => {
  const { viewport } = setup();
  const editor = document.createElement('textarea');
  document.body.append(editor);
  try {
    editor.focus();
    vi.stubGlobal('innerHeight', 51);
    vi.stubGlobal('scrollY', 245);
    viewport.height = 19;
    viewport.offsetTop = 245;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(20);
    expect([offset(), size()]).toEqual(['245px', '44px']);
    vi.stubGlobal('innerHeight', 230);
    vi.stubGlobal('scrollY', 66);
    viewport.height = -8;
    viewport.offsetTop = 66;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(20);
    expect([offset(), size()]).toEqual(['66px', '44px']);
    editor.blur();
    vi.advanceTimersByTime(20);
    expect(size()).toBe('');
  } finally {
    editor.remove();
  }
});

it.each(['settings-panel', 'form-dialog', 'main-content', 'chat-pending'])('%s 缩短多行输入时露出末行，保留中段光标和手动回看', (name) => {
  const { viewport } = setup();
  const panel = document.createElement('div');
  panel.className = name;
  if (name === 'main-content') panel.id = name;
  else panel.setAttribute('role', 'dialog');
  const field = document.createElement('textarea');
  field.value = '第一行\n最后一行';
  Object.defineProperty(field, 'scrollHeight', { value: 160 });
  panel.append(field);
  document.body.append(panel);
  const resize = (height: number) => {
    viewport.height = height;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(50);
  };
  try {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    resize(66);
    expect(field.scrollTop).toBeGreaterThan(0);
    field.scrollTop = 7;
    viewport.offsetTop = 30;
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(50);
    expect(field.scrollTop).toBe(7);
    field.setSelectionRange(1, 1);
    resize(52);
    expect(field.scrollTop).toBe(7);
    field.setSelectionRange(1, field.value.length);
    resize(46);
    expect(field.scrollTop).toBe(7);
  } finally {
    panel.remove();
  }
});

it('短横屏收起键盘时，设置表单缩短仍露出末行，滚动后不回拉', () => {
  const { viewport } = setup();
  const panel = document.createElement('div');
  panel.className = 'settings-panel';
  const field = document.createElement('textarea');
  field.value = '第一行\n最后一行';
  Object.defineProperty(field, 'scrollHeight', { value: 160 });
  panel.append(field);
  document.body.append(panel);
  try {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    vi.stubGlobal('innerHeight', 240);
    viewport.height = 240;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(150);
    expect(root.dataset.viewportReduced).toBeUndefined();
    expect(field.scrollTop).toBeGreaterThan(0);
    field.scrollTop = 7;
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(150);
    expect(field.scrollTop).toBe(7);
  } finally {
    panel.remove();
  }
});

it.each(['settings-panel', 'main-content'])('%s 在首帧之后又被输入法滚动时补足一次，手动接管后不回拉', (name) => {
  const { viewport } = setup();
  const panel = document.createElement('div');
  panel.className = name;
  if (name === 'main-content') panel.id = name;
  const field = document.createElement('textarea');
  field.value = '末行';
  Object.defineProperty(field, 'scrollHeight', { value: 160 });
  panel.append(field);
  document.body.append(panel);
  try {
    field.focus();
    for (const height of [66, 52]) {
      viewport.height = height;
      viewport.dispatchEvent(new Event('resize'));
      vi.advanceTimersByTime(50);
      expect(field.scrollTop).toBeGreaterThan(0);
      if (height === 52) field.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      field.scrollTop = 5;
      vi.advanceTimersByTime(150);
      expect(field.scrollTop).toBe(height === 66 ? 160 : 5);
    }
  } finally {
    panel.remove();
  }
});

it.each([false, true])('设置聚焦滚动持续到 170ms，等停稳后补查，手动接管 %s', (manual) => {
  const { viewport } = setup();
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  const panel = document.createElement('div');
  panel.className = 'settings-panel';
  const field = document.createElement('textarea');
  field.value = '末行';
  panel.append(field);
  document.body.append(panel);
  try {
    panel.getBoundingClientRect = () => new DOMRect(0, 0, 300, 200);
    field.getBoundingClientRect = () => new DOMRect(0, 50 - panel.scrollTop, 280, 100);
    field.focus();
    viewport.height = 240;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(50);
    for (let i = 1; i <= 6; i++) {
      vi.advanceTimersByTime(20);
      if (manual && i === 4) panel.dispatchEvent(new Event('touchmove', { bubbles: true }));
      panel.scrollTop = i * 30;
      panel.dispatchEvent(new Event('scroll'));
    }
    vi.advanceTimersByTime(70);
    if (manual) expect(panel.scrollTop).toBe(180);
    else expect(field.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
  } finally {
    clock.mockRestore();
    panel.remove();
  }
});

it('横屏问答只剩一行时露出末尾光标，不打断中段修改、手动回看或已失焦的草稿', () => {
  const { viewport } = setup();
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.className = 'chat-input';
  const draft = document.createElement('textarea');
  draft.value = '一段长问题\n最后一行';
  Object.defineProperty(draft, 'scrollHeight', { value: 160 });
  dialog.append(draft);
  document.body.append(dialog);
  const resize = (height: number) => {
    viewport.height = height;
    viewport.dispatchEvent(new Event('resize'));
  };
  try {
    draft.focus();
    draft.setSelectionRange(draft.value.length, draft.value.length);
    resize(376);
    vi.advanceTimersByTime(50);
    expect(draft.scrollTop).toBe(0);
    resize(19);
    vi.advanceTimersByTime(50);
    expect(draft.scrollTop).toBeGreaterThan(0);

    draft.scrollTop = 5;
    viewport.offsetTop = 40;
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(50);
    expect(draft.scrollTop).toBe(5);
    draft.setSelectionRange(1, draft.value.length);
    resize(45);
    vi.advanceTimersByTime(50);
    expect(draft.scrollTop).toBe(5);
    draft.setSelectionRange(draft.value.length, draft.value.length);
    resize(44);
    vi.advanceTimersByTime(17);
    draft.blur();
    vi.advanceTimersByTime(50);
    expect(draft.scrollTop).toBe(5);
  } finally {
    dialog.remove();
  }
});

it('Chrome 旋转时即使收起键盘也跟随草稿末行，保留手动回看和中段光标', () => {
  const { viewport } = setup();
  const box = document.createElement('div');
  box.className = 'chat-input';
  const draft = document.createElement('textarea');
  box.append(draft);
  document.body.append(box);
  draft.value = '多行问题\n还在继续输入';
  Object.defineProperty(draft, 'scrollHeight', { value: 280 });
  const resize = (width: number, height: number, inner: number) => {
    vi.stubGlobal('innerHeight', inner);
    Object.assign(viewport, { width, height });
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(60);
  };
  try {
    draft.focus();
    draft.setSelectionRange(draft.value.length, draft.value.length);
    resize(412, 471, 783);
    draft.scrollTop = 0;
    resize(863, 304, 304);
    expect(size()).toBe('');
    expect(draft.scrollTop).toBeGreaterThan(0);
    draft.scrollTop = 10;
    resize(863, 304, 304);
    expect(draft.scrollTop).toBe(10);
    resize(412, 783, 783);
    expect(draft.scrollTop).toBeGreaterThan(10);
    draft.setSelectionRange(1, 1);
    draft.scrollTop = 5;
    resize(863, 304, 304);
    expect(draft.scrollTop).toBe(5);
  } finally {
    box.remove();
  }
});
