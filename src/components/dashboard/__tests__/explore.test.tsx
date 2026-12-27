// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildExploration } from '../exploration';
import { Explorer } from '../explorer';

vi.mock('next/dynamic', () => ({ default: () =>
  ({ onFocusPage }: { onFocusPage: (id: string) => void }) =>
    <button onClick={() => onFocusPage('newer-snapshot')}>Late page</button> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
afterEach(cleanup);

const pages = ['alpha', 'beta', 'gamma', 'island', 'log'].map((slug, index) => ({
  slug, title: slug.toUpperCase(), summary: 'Description of ' + slug, subjectId: 'a',
  updatedAt: '2026-11-' + (10 + index), tags: slug === 'log' ? ['meta'] : ['ideas'],
}));
const links = [
  ['alpha', 'beta'], ['alpha', 'beta'], ['beta', 'alpha'], ['gamma', 'beta'],
  ['beta', 'beta'], ['gamma', 'log'], ['alpha', 'missing'], ['beta', 'island', 'b'],
].map(([sourceSlug, targetSlug, targetSubjectId]) => ({
  sourceSlug, targetSlug, subjectId: 'a', targetSubjectId: targetSubjectId ?? 'a',
}));
const model = () => buildExploration('a', pages, links);

describe('探索首页', () => {
  it('按实际邻居数选择起点，区分双向与单向，丢弃不属于此图的关系', () => {
    const data = model();
    expect(data.pages.map(p => p.slug)).toEqual(['island', 'gamma', 'beta', 'alpha']);
    expect(data.initial).toBe('beta');
    expect(data.edges).toHaveLength(3);
    expect(data.edges).toContainEqual(['gamma', 'beta']);
    expect(buildExploration('a', [], links).initial).toBeNull();
  });

  it('选点在原地更新预览，能逐层探索、返回，并准确打开当前主题页面', () => {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const preview = () => screen.getByRole('region', { name: 'Page preview' });
    expect(within(preview()).getByRole('heading', { name: 'BETA' })).toBeTruthy();
    expect(within(preview()).getByText('Both ways')).toBeTruthy();
    expect(within(preview()).getByText('Links here')).toBeTruthy();
    const map = screen.getByRole('group', { name: 'Connected pages' });
    fireEvent.click(within(map).getByRole('button', { name: 'Explore GAMMA' }));
    expect(within(preview()).getByText('Description of gamma')).toBeTruthy();
    expect(within(preview()).getByRole('link', { name: 'Open page' }).getAttribute('href')).toBe('/wiki/gamma?s=ml');
    fireEvent.click(screen.getByRole('button', { name: 'Previous node' }));
    expect(within(preview()).getByText('Description of beta')).toBeTruthy();
    fireEvent.click(within(preview()).getByRole('button', { name: 'Explore ALPHA' }));
    expect(within(preview()).getByText('Description of alpha')).toBeTruthy();
  });

  it('键盘选择节点后焦点落在新中心，选择关联列表后焦点落在预览标题', () => {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const map = screen.getByRole('group', { name: 'Connected pages' });
    const node = within(map).getByRole('button', { name: 'Explore GAMMA' });
    node.focus();
    fireEvent.click(node, { detail: 0 });
    expect(document.activeElement).toBe(within(map).getByRole('link', { name: 'Read GAMMA' }));
    const preview = screen.getByRole('region', { name: 'Page preview' });
    const related = within(preview).getByRole('button', { name: 'Explore BETA' });
    related.focus();
    fireEvent.click(related, { detail: 0 });
    expect(document.activeElement).toBe(within(preview).getByRole('heading', { name: 'BETA' }));
  });

  it('关联行可一步直达阅读，聚焦按钮与直达链接为兄弟且不嵌套交互元素', () => {
  render(<Explorer data={model()} subjectSlug="ml" />);
  const preview = screen.getByRole('region', { name: 'Page preview' });
  const rows = Array.from(preview.querySelectorAll('.connected-pages li'));
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.querySelector('button a, a button, button button, a a')).toBeNull();
    const focus = row.querySelector('button')!;
    const direct = row.querySelector('a')!;
    expect(focus.parentElement).toBe(direct.parentElement);
    expect(focus.parentElement?.classList.contains('explore-neighbor')).toBe(true);
    expect(direct.classList.contains('explore-direct')).toBe(true);
  }
  const focus = within(preview).getByRole('button', { name: 'Explore GAMMA' });
  const row = focus.closest('li')!;
  const direct = within(row).getByRole('link', { name: 'Read GAMMA' });
  expect(direct.getAttribute('href')).toBe('/wiki/gamma?s=ml');
  expect(row.querySelector('a button, button a')).toBeNull();
  fireEvent.click(focus, { detail: 1 });
  expect(within(preview).getByRole('heading', { name: 'GAMMA' })).toBeTruthy();
  const related = within(preview).getByRole('button', { name: 'Explore BETA' });
  related.focus();
  fireEvent.click(related, { detail: 0 });
  expect(document.activeElement).toBe(within(preview).getByRole('heading', { name: 'BETA' }));
});

it('直达图标在桌面悬停或聚焦时显示，触屏与窄屏始终可见', () => {
  const css = readFileSync('src/app/exploration.css', 'utf8');
  expect(css).toMatch(/@media \(hover: hover\) and \(min-width: 640px\)/);
  expect(css).toContain('.explore-neighbor:hover .explore-direct');
  expect(css).toContain('.explore-neighbor:focus-within .explore-direct');
});

it('可以从列表切到无链接页面，空项目不产生虚构关系', () => {
    const { rerender } = render(<Explorer data={model()} subjectSlug="ml" />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Choose a page' }), { target: { value: 'island' } });
    expect(screen.getByText('No connections yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open page' }).getAttribute('href')).toBe('/wiki/island?s=ml');
    rerender(<Explorer data={buildExploration('b', [], [])} subjectSlug="empty" />);
    expect(screen.queryByRole('link', { name: 'Open page' })).toBeNull();
  });
});

it('选择时原节点移向中心，返回会取消尚在运动的旧节点，开启减少动态效果时不播放', () => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => media);
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    Object.defineProperties(field, { clientWidth: { value: 600 }, clientHeight: { value: 400 } });
    const visit = () => fireEvent.click(within(field).getByRole('button', { name: 'Explore GAMMA' }));
    expect(animate).not.toHaveBeenCalled();
    visit();
    expect(animate).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ translate: '210px 0px' })]),
      expect.objectContaining({ duration: 240 }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Previous node' }));
    expect(cancel).toHaveBeenCalled();
    cancel.mockClear();
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    expect(cancel).toHaveBeenCalled();
    animate.mockClear();
    visit();
    expect(animate).not.toHaveBeenCalled();
    expect(within(field).getByRole('link', { name: 'Read GAMMA' })).toBe(document.activeElement);
  } finally {
    if (original) Object.defineProperty(Element.prototype, 'animate', original);
    else Reflect.deleteProperty(Element.prototype, 'animate');
    vi.unstubAllGlobals();
  }
});

it('切换节点只替换预览内容，读屏通知区域保持挂载', () => {
  const tree = render(<Explorer data={model()} subjectSlug="ml" />);
  const live = tree.container.querySelector('.explorer-preview [aria-live="polite"]')!;
  const field = screen.getByRole('group', { name: 'Connected pages' });
  fireEvent.click(within(field).getByRole('button', { name: 'Explore GAMMA' }));
  expect(live.isConnected).toBe(true);
  expect(live.textContent).toContain('Description of gamma');
});

it('全图来自更新的快照时，不向首页历史写入尚不存在的节点', () => {
  render(<Explorer data={model()} subjectSlug="ml" />);
  fireEvent.click(screen.getByRole('button', { name: /full map/i }));
  fireEvent.click(screen.getByText('Late page'));
  expect((screen.getByRole('button', { name: /previous node/i }) as HTMLButtonElement).disabled).toBe(true);
});

it('局部图缩放、平移、单点拖动与复位保持预览独立，拖动结束不误选节点', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    Object.defineProperties(field, { clientWidth: { value: 700 }, clientHeight: { value: 320 } });
    const node = within(field).getByRole('button', { name: 'Explore GAMMA' });
    const center = within(field).getByRole('link', { name: 'Read BETA' });
    const x = () => parseFloat(node.style.left);
    const initial = x();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(x()).toBeGreaterThan(initial);
    fireEvent.click(screen.getByRole('button', { name: 'Reset map' }));
    expect(x()).toBe(initial);
    const drag = (target: Element, dx: number) => {
      fireEvent.pointerDown(target, { button: 0, clientX: 300, clientY: 100 });
      fireEvent.pointerMove(window, { clientX: 300 + dx, clientY: 100 });
      fireEvent.pointerUp(window);
    };
    const cx = center.style.left;
    drag(node, -31);
    fireEvent.click(node, { detail: 1 });
    expect(document.body.style.cursor).toBe('');
    expect(x()).toBeLessThan(initial);
    expect(center.style.left).toBe(cx);
    expect(
      within(screen.getByRole('region', { name: 'Page preview' })).getByText('Description of beta'),
    ).toBeTruthy();
    drag(field, -24);
    expect(center.style.left).not.toBe(cx);
    fireEvent.click(screen.getByRole('button', { name: 'Reset map' }));
    expect(x()).toBe(initial);
    fireEvent.click(node);
    expect(within(field).getByRole('link', { name: 'Read GAMMA' }).style.left).toBe(cx);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([44, 32])('按 %i px 的实际热区约束节点，避免重叠或裁去边缘', (diameter) => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    const node = within(field).getByRole('button', { name: 'Explore GAMMA' });
    Object.defineProperty(node, 'offsetWidth', { value: diameter });
    const x = () => (parseFloat(node.style.left) * 680) / 100;
    const start = x();
    const move = (target: number) => {
      fireEvent.pointerDown(node, { button: 0, clientX: Math.round(x()), clientY: 145 });
      fireEvent.pointerMove(window, { clientX: target, clientY: 145 });
      fireEvent.pointerUp(window);
    };
    move(340 + 41);
    expect(x()).toBeCloseTo(diameter === 44 ? start : 381, 0);
    move(680 - 19);
    expect(x()).toBeCloseTo(diameter === 44 ? start : 661, 0);
    move(340 + 50);
    expect(x()).toBeCloseTo(390, 0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('拖近中心后连续缩小仍留足触控直径，再次拖动和复位以屏幕位置为准', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    const node = within(field).getByRole('button', { name: 'Explore GAMMA' });
    Object.defineProperty(node, 'offsetWidth', { value: 44 });
    const x = () => (parseFloat(node.style.left) * 680) / 100;
    const move = (dx: number) => {
      fireEvent.pointerDown(node, { button: 0, clientX: 300, clientY: 145 });
      fireEvent.pointerMove(window, { clientX: 300 + dx, clientY: 145 });
      fireEvent.pointerUp(window);
    };
    const start = x();
    move(340 + 56 - start);
    expect(x()).toBeCloseTo(396);
    const shrink = screen.getByRole('button', { name: 'Zoom out' });
    for (let i = 0; i < 2; ++i) {
      fireEvent.click(shrink);
      expect(x() - 340).toBeGreaterThanOrEqual(44);
      expect(x() - 340).toBeLessThanOrEqual(56);
    }
    const afterZoom = x();
    move(18);
    expect(x()).toBeCloseTo(afterZoom + 18);
    fireEvent.click(screen.getByRole('button', { name: 'Reset map' }));
    expect(x()).toBeCloseTo(start);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([44, 32])('中心文章的文字标签避开拖到下方的 %i px 邻居热区', (diameter) => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    const node = within(field).getByRole('button', { name: 'Explore GAMMA' });
    Object.defineProperty(node, 'offsetWidth', { value: diameter });
    // 测试画布为 680 × 308，两个邻居初始分居中心的左右两侧。
    const start = parseFloat(node.style.left) * 6.8;
    fireEvent.pointerDown(node, { button: 0, clientX: start, clientY: 145 });
    fireEvent.pointerMove(window, { clientX: 340, clientY: 213 });
    fireEvent.pointerUp(window);
    expect(parseFloat(node.style.left)).toBeCloseTo(50);
    expect((parseFloat(node.style.top) - 47) * 3.08).toBeCloseTo(68);
    const label = field.querySelector<HTMLElement>('.map-center .map-label')!;
    expect(parseFloat(label.style.top) + 24 + 2).toBeLessThanOrEqual(68 - diameter / 2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([44, 32])('拖动 %i px 节点越过中心后缩小，完整热区仍在画布内', (diameter) => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    const node = within(field).getByRole('button', { name: 'Explore GAMMA' });
    Object.defineProperty(node, 'offsetWidth', { value: diameter });
    const x = () => (parseFloat(node.style.left) * 680) / 100;
    const start = x();
    fireEvent.pointerDown(node, { button: 0, clientX: start, clientY: 145 });
    fireEvent.pointerMove(window, { clientX: 24, clientY: 205 });
    fireEvent.pointerUp(window);
    expect(x()).toBeCloseTo(24);
    const shrink = screen.getByRole('button', { name: 'Zoom out' });
    for (let i = 0; i < 2; i++) {
      fireEvent.click(shrink);
      expect(x()).toBeGreaterThanOrEqual(Math.max(18, diameter / 2));
      expect(x()).toBeLessThanOrEqual(24);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Reset map' }));
    expect(x()).toBeCloseTo(start);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(['pointercancel', 'blur', 'resize'])('局部图位移后收到 %s 时还原本次拖动并忽略迟到的指针事件', (end) => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.stubGlobal('innerWidth', 390);
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    const center = within(field).getByRole('link', { name: 'Read BETA' });
    const move = (target: HTMLElement, dx: number) => {
      fireEvent.pointerDown(target, { button: 0, clientX: 320, clientY: 100 });
      fireEvent.pointerMove(window, { clientX: 320 + dx, clientY: 100 });
    };
    move(field, -18);
    fireEvent.pointerUp(window);
    const saved = center.style.left;
    expect(saved).not.toBe('50%');
    move(end === 'blur' ? center : field, 23);
    expect(center.style.left).not.toBe(saved);
    if (end === 'resize') vi.stubGlobal('innerWidth', 1280);
    fireEvent(window, new Event(end));
    expect(center.style.left).toBe(saved);
    expect(document.body.style.userSelect).toBe('');
    fireEvent.pointerMove(window, { clientX: 480, clientY: 90 });
    fireEvent.pointerUp(window);
    expect(center.style.left).toBe(saved);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('触屏和鼠标各有主指针时，只有发起拖动的指针能移动或结束局部图手势', () => {
  class MixedPointer extends MouseEvent {
    isPrimary = true;
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = this.pointerId === 1 ? 'touch' : 'mouse';
    }
  }
  vi.stubGlobal('PointerEvent', MixedPointer);
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    const node = within(field).getByRole('link', { name: 'Read BETA' });
    const initial = node.style.left;
    fireEvent.pointerDown(field, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 128, clientY: 100 });
    const moved = node.style.left;
    expect(moved).not.toBe(initial);
    fireEvent.pointerDown(field, { pointerId: 2, clientX: 80, clientY: 80 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 150, clientY: 80 });
    fireEvent.pointerUp(window, { pointerId: 2 });
    expect(node.style.left).toBe(moved);
    fireEvent.pointerMove(window, { clientX: 145, clientY: 100 });
    expect(parseFloat(node.style.left)).toBeGreaterThan(parseFloat(moved));
    fireEvent.pointerCancel(window);
    expect(node.style.left).toBe(initial);
    expect(field.style.userSelect).toBe('');
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(['空白', '节点'])('浏览器将触点派给邻近标签时，按起点处的%s决定平移还是拖动节点', (hit) => {
  class TouchPointer extends MouseEvent {
    pointerType = 'touch';
    pointerId = 1;
  }
  vi.stubGlobal('PointerEvent', TouchPointer);
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    const center = within(field).getByRole('link', { name: 'Read BETA' });
    const node = within(field).getByRole('button', { name: 'Explore GAMMA' });
    const label = node.querySelector('.map-label')!;
    const pick = vi.fn(() => hit === '空白' ? field : label);
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: pick });
    const start = parseFloat(node.style.left);
    fireEvent.pointerDown(label, { clientX: 192, clientY: 257 });
    fireEvent.pointerMove(window, { clientX: 212, clientY: 257 });
    fireEvent.pointerMove(window, { clientX: 247, clientY: 257 });
    fireEvent.pointerUp(window);
    expect((parseFloat(center.style.left) - 50) * 6.8).toBeCloseTo(hit === '空白' ? 55 : 0);
    expect((parseFloat(node.style.left) - start) * 6.8).toBeCloseTo(55);
    expect(pick).toHaveBeenCalledOnce();
    expect(pick).toHaveBeenCalledWith(192, 257);
  } finally {
    if (original) Object.defineProperty(document, 'elementFromPoint', original);
    else Reflect.deleteProperty(document, 'elementFromPoint');
    vi.unstubAllGlobals();
  }
});

it('手机轻触节点容许手指微移，纵滑页面不拖动背景，第二指不接管横拖', () => {
  class TouchPointer extends MouseEvent {
    pointerType = 'touch';
    pointerId: number;
    isPrimary: boolean;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.isPrimary = this.pointerId === 1;
    }
  }
  vi.stubGlobal('PointerEvent', TouchPointer);
  try {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const field = screen.getByRole('group', { name: 'Connected pages' });
    const node = within(field).getByRole('button', { name: 'Explore GAMMA' });
    const left = node.style.left;
    fireEvent.pointerDown(node, { clientX: 210, clientY: 180 });
    fireEvent.pointerMove(window, { clientX: 215, clientY: 181 });
    fireEvent.pointerUp(window);
    expect(node.style.left).toBe(left);
    fireEvent.click(node, { detail: 1 });
    const center = within(field).getByRole('link', { name: 'Read GAMMA' });
    const top = center.style.top;
    fireEvent.pointerDown(field, { clientX: 100, clientY: 200 });
    fireEvent.pointerMove(window, { clientX: 101, clientY: 184 });
    fireEvent.pointerCancel(window);
    expect(center.style.top).toBe(top);
    fireEvent.pointerDown(field, { clientX: 100, clientY: 200 });
    fireEvent.pointerDown(field, { pointerId: 2, clientX: 10, clientY: 50 });
    fireEvent.pointerMove(window, { clientX: 120, clientY: 200 });
    expect(parseFloat(center.style.left)).toBeGreaterThan(50);
    expect(document.body.style.userSelect).toBe('');
    fireEvent.pointerUp(window);
    expect(field.style.userSelect).toBe('');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('局部图给同主题重名文章加路径，导航和预览仍依据原始身份，其他文章标题不变', () => {
  const records = pages.map((p) => (['alpha', 'gamma'].includes(p.slug) ? { ...p, title: 'Attention' } : p));
  render(<Explorer data={buildExploration('a', records, links)} subjectSlug="ml" />);
  const chooser = screen.getByRole('combobox');
  expect(within(chooser).getByRole('option', { name: 'Attention · alpha' })).toBeTruthy();
  expect(within(chooser).getByRole('option', { name: 'Attention · gamma' })).toBeTruthy();
  expect(within(chooser).getByRole('option', { name: 'BETA' })).toBeTruthy();
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Page preview' })).getByRole('button', {
      name: 'Explore Attention · alpha',
    }),
  );
  expect(screen.getByRole('link', { name: 'Open page' }).getAttribute('href')).toBe('/wiki/alpha?s=ml');
  expect(records[0].title).toBe('Attention');
});
