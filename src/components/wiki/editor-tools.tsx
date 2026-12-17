'use client';

import type { RefObject } from 'react';
import {
  Bold,
  Italic,
  Heading2,
  Quote,
  Code2,
  Sigma,
  Link2,
  Link as Url,
  List,
  SquareCode,
  MessageSquareText,
  Table2,
  Workflow,
} from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { IconButton } from '@/components/ui/icon-button';
import { wrapEditorSelection } from './editor-state';

const tools = [
  ['edit.bold', Bold, '**', '**'],
  ['edit.italic', Italic, '*', '*'],
  ['edit.heading', Heading2, '\n## ', ''],
  ['edit.quote', Quote, '\n> ', ''],
  ['edit.code', Code2, '`', '`'],
  ['edit.math', Sigma, '$', '$'],
  ['edit.wiki', Link2, '[[', ']]'],
  ['edit.link', Url, '[', '](https://)'],
  ['edit.list', List, '\n- ', ''],
  ['edit.block', SquareCode, '\n```\n', '\n```\n'],
  ['edit.callout', MessageSquareText, '\n> [!intuition]\n> ', '\n'],
  ['edit.table', Table2, '\n| ', ' |   |\n| --- | --- |\n|   |   |\n'],
  ['edit.diagram', Workflow, '\n```mermaid\nflowchart LR\n  A[', ' ] --> B\n```\n'],
] as const;

export function EditorTools({
  root,
  change,
}: {
  root: RefObject<HTMLElement | null>;
  change: (text: string) => void;
}) {
  const { t } = useI18n();
  function insert(prefix: string, suffix: string) {
    const area = root.current?.querySelector('textarea');
    if (!area) return;
    const { selectionStart: start, selectionEnd: end, value } = area;
    const result = wrapEditorSelection(value, start, end, prefix, suffix, t('edit.placeholder'));
    area.focus({ preventScroll: true });
    // 原生插入保留撤销栈，缺少该能力的环境走受控组件更新。
    const inserted = document.execCommand?.(
      'insertText',
      false,
      result.text.slice(start, result.end + suffix.length),
    );
    if (!inserted) change(result.text);
    requestAnimationFrame(() => area.setSelectionRange(result.start, result.end));
  }
  return (
    <div
      role="group"
      aria-label={t('edit.tools')}
      className="editor-tools grid shrink-0 items-center gap-0.5 border-b border-border-subtle px-2 py-1.5"
    >
      {tools.map(([key, Icon, prefix, suffix]) => (
        <IconButton
          type="button"
          key={key}
          aria-label={t(key)}
          title={t(key)}
          className="w-full"
          size="base"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => insert(prefix, suffix)}
        >
          <Icon aria-hidden />
        </IconButton>
      ))}
    </div>
  );
}
