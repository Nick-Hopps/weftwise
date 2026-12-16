'use client';

import dynamic from 'next/dynamic';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { isImeComposing } from '@/lib/keyboard';
import { useUIStore } from '@/stores/ui-store';
import { useI18n } from '@/components/i18n-provider';

// @uiw/react-md-editor 触碰 window，必须 ssr:false 且只在 client 组件内动态加载。
// nohighlight 入口避免每次输入都用 Prism 同步处理整篇 Markdown；富预览仍由 EditorPreview 提供。
const MDEditor = dynamic(() => import('@uiw/react-md-editor/nohighlight'), {
  ssr: false,
  loading: () => <EditorLoading />,
});

interface MdEditorProps {
  value: string;
  onChange: (next: string) => void;
}

function EditorLoading() {
  const { t } = useI18n();

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="flex h-full flex-col border border-border bg-surface"
    >
      <span className="sr-only">{t('wiki.editor.loading')}</span>
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {Array.from({ length: 8 }, (_, index) => (
          <span key={index} className="h-8 w-8 animate-pulse rounded bg-subtle" />
        ))}
      </div>
      <div className="flex-1 animate-pulse bg-subtle/40" />
    </div>
  );
}

export function MdEditor({ value, onChange }: MdEditorProps) {
  const { t } = useI18n();
  const { apple, key } = useShortcuts();
  const darkMode = useUIStore((s) => s.darkMode);
  return (
    <div
      className="wiki-md-editor h-full"
      data-color-mode={darkMode ? 'dark' : 'light'}
      onKeyDownCapture={(event) => {
        // 库在 textarea 上原生订阅按键。组合输入、AltGr 和长按不能被它识别成格式命令。
        const modified = event.ctrlKey || event.metaKey;
        if (
          isImeComposing(event) ||
          (modified && (event.altKey || event.repeat || event.ctrlKey === event.metaKey))
        ) {
          event.stopPropagation();
          return;
        }
        // 只保留本平台的搜索组合在编辑器内。另一种修饰键仍交给系统的文本编辑命令。
        if (modified && event.metaKey === apple && event.key.toUpperCase() === key('search').key) {
          event.preventDefault();
        }
      }}
    >
      <MDEditor
        value={value}
        onChange={(v) => onChange(v ?? '')}
        height="100%"
        preview="edit"
        highlightEnable={false}
        // 隐藏工具栏并不会禁用内置的 K 插图和 / 注释，两者会改写选区。
        commandsFilter={(command) =>
          command.keyCommand === 'image' || command.keyCommand === 'comment' ? false : command
        }
        hideToolbar
        visibleDragbar={false}
        textareaProps={{ 'aria-label': t('edit.input'), spellCheck: false }}
      />
    </div>
  );
}
