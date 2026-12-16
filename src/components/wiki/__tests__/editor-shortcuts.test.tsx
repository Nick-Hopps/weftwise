// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { MdEditor } from '../md-editor';

// 真实编辑器在 textarea 上注册原生监听，普通替身不能复现隐藏的图片命令。
vi.mock('next/dynamic', async () => {
  const actual = await import('@uiw/react-md-editor/nohighlight');
  return { default: () => actual.default };
});
afterEach(() => cleanup());
function setup() {
  const change = vi.fn();
  render(<MdEditor value="Original" onChange={change} />);
  const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
  editor.focus();
  editor.setSelectionRange(0, 8);
  return { change, editor };
}
it.each([
  { key: 'k', ctrlKey: true },
  { key: 'K', metaKey: true, shiftKey: true },
  { key: '/', metaKey: true },
  { key: 'b', ctrlKey: true, keyCode: 229 },
  { key: 'i', ctrlKey: true, isComposing: true },
  { key: 'b', ctrlKey: true, repeat: true },
  { key: 'i', ctrlKey: true, altKey: true },
])('工作台命令和合成输入不能意外改写 Markdown %o', (event) => {
  const { editor, change } = setup();
  fireEvent.keyDown(editor, event);
  expect(editor.value).toBe('Original');
  expect(change).not.toHaveBeenCalled();
});
it('保留源码区正常的强调快捷键', () => {
  const { editor, change } = setup();
  fireEvent.keyDown(editor, { key: 'b', ctrlKey: true });
  expect(change).toHaveBeenCalledWith('**Original**');
});

it.each(['MacIntel', 'Win32'])(
  '%s 源码区按搜索键既不跳转也不触发默认编辑行为，另一套系统修饰键交还系统',
  (platform) => {
    const mock = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    try {
      const { editor, change } = setup();
      const mac = platform === 'MacIntel';
      expect(fireEvent.keyDown(editor, { key: 'k', ctrlKey: !mac, metaKey: mac })).toBe(false);
      expect(fireEvent.keyDown(editor, { key: 'k', ctrlKey: mac, metaKey: !mac })).toBe(true);
      expect(change).not.toHaveBeenCalled();
    } finally {
      mock.mockRestore();
    }
  },
);
