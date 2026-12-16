import type { MessageKey } from './i18n/messages';
import { isPlainEscape } from './keyboard';

type Binding = {
  key: string;
  label: MessageKey;
  section: 'workspace' | 'reading' | 'editor';
  shift?: boolean | 'mac';
};

// 仅注册工作台自己消费的组合。浏览器接管快捷键时，工具栏与设置仍有同一个入口。
const bindings = {
  search: { key: 'K', label: 'keys.search', section: 'workspace' },
  subject: { key: 'K', shift: true, label: 'keys.subject', section: 'workspace' },
  settings: { key: ',', shift: 'mac', label: 'settings.title', section: 'workspace' },
  shortcuts: { key: '/', label: 'settings.shortcuts', section: 'workspace' },
  ask: { key: 'Enter', shift: true, label: 'nav.ask', section: 'workspace' },
  ingest: { key: 'I', label: 'ingest.new', section: 'workspace' },
  navigation: { key: 'B', label: 'keys.navigation', section: 'workspace' },
  escape: { key: 'Escape', label: 'keys.escape', section: 'workspace' },
  context: { key: '\\', label: 'keys.context', section: 'reading' },
  focus: { key: 'F', shift: true, label: 'nav.focusMode', section: 'reading' },
  edit: { key: 'E', shift: true, label: 'wiki.actions.edit', section: 'reading' },
  save: { key: 'S', label: 'keys.save', section: 'editor' },
} as const satisfies Record<string, Binding>;
export type ShortcutId = keyof typeof bindings;
export const workspaceKeys = Object.keys(bindings) as ShortcutId[];

export function shortcut(id: ShortcutId, apple: boolean) {
  const binding: Binding = bindings[id];
  const shift = binding.shift === 'mac' ? apple : !!binding.shift;
  const { key, label, section } = binding;
  const aria = id === 'escape' ? key : (apple ? 'Meta+' : 'Control+') + (shift ? 'Shift+' : '') + key;
  const display =
    id === 'escape'
      ? 'Esc'
      : apple
        ? '⌘' + (shift ? '⇧' : '') + (key === 'Enter' ? '↵' : key)
        : aria.replace('Control', 'Ctrl');
  return { key, label, section, shift, aria, display };
}

export function matchShortcut(event: KeyboardEvent, apple: boolean): ShortcutId | undefined {
  if (isPlainEscape(event)) return 'escape';
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey === event.metaKey ||
    event.metaKey !== apple
  )
    return;
  const target = event.target instanceof Element ? event.target : null;
  if (
    target?.closest(
      'input,textarea,select,[role="textbox"],[role="searchbox"],[role="combobox"],[contenteditable]:not([contenteditable="false"])',
    )
  )
    return;
  // 带 Shift 的逗号在美式键盘上报告 <，其余字母按用户当前键盘布局匹配。
  const key = event.shiftKey && (event.code === 'Comma' || event.key === '<') ? ',' : event.key;
  return workspaceKeys.find((id) => {
    if (id === 'escape') return false;
    const binding = shortcut(id, apple);
    return event.shiftKey === binding.shift && key.toLowerCase() === binding.key.toLowerCase();
  });
}

/** 保存只在编辑器内部转交，兼容外接键盘用另一种主修饰键。 */
export function isEditorSave(event: KeyboardEvent) {
  return (
    event.ctrlKey !== event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    event.key.toUpperCase() === bindings.save.key
  );
}
