import { expect, it } from 'vitest';
import { resolveWorkspace } from '../workspace-layout';

const prefs = {
  sidebarWidth: 256,
  contextPanelWidth: 304,
  desktopCollapsed: false,
  desktopContextOpen: null,
  mode: 'standard' as const,
  reading: true,
  comparing: false,
  drawer: false,
};

it.each([
  [1023, false, false],
  [1024, true, false],
  [1279, true, false],
  [1280, true, false],
  [1439, true, false],
  [1440, true, true],
  [2560, true, true],
])('宽度 %i 的自动布局', (viewport, navigation, docked) => {
  expect(resolveWorkspace({ ...prefs, viewport })).toMatchObject({ navigation, docked });
});

it('对照释放两侧，临时阅读模式能在窄桌面并排显示上下文，专注模式隐藏两侧', () => {
  const setup = { ...prefs, viewport: 1024, desktopContextOpen: false };
  expect(resolveWorkspace({ ...setup, mode: 'reading' })).toMatchObject({ navigation: false, docked: true });
  expect(resolveWorkspace({ ...setup, mode: 'focus' })).toMatchObject({ navigation: false, docked: false });
  expect(
    resolveWorkspace({ ...setup, viewport: 1440, comparing: true, desktopContextOpen: true }),
  ).toMatchObject({ navigation: false, docked: false });
  expect(resolveWorkspace({ ...setup, drawer: true })).toMatchObject({
    navigation: true,
    sheet: true,
    docked: false,
  });
  expect(resolveWorkspace({ ...setup, reading: false, drawer: true })).toMatchObject({
    sheet: false,
    docked: false,
  });
});

it('窄窗调宽不能挤掉正文，手动宽度在放宽后仍可使用', () => {
  for (const viewport of [1024, 1279, 1280, 1400, 1440, 1920]) {
    const layout = resolveWorkspace({
      ...prefs,
      viewport,
      desktopContextOpen: true,
      sidebarWidth: 400,
      contextPanelWidth: 360,
    });
    expect(viewport - layout.left - (layout.docked ? layout.right : 0)).toBeGreaterThanOrEqual(640);
  }
});
