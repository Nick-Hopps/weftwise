// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DeferredEditorPreview } from '../deferred-editor-preview';

vi.mock('../page-renderer', () => ({ default: ({ content }: { content: string }) => <p>{content}</p> }));
afterEach(cleanup);

it('预览标题与正文来自同一个防抖快照，支持引号、注释、CRLF 和暂时未完成的输入', async () => {
  const preview = (source: string) => <DeferredEditorPreview source={source} slug="page" />;
  const view = render(preview('---\r\ntitle: "New: title" # note\r\n---\r\nnew body'));
  expect(screen.getByRole('heading').textContent).toBe('New: title');
  view.rerender(preview('---\ntitle: Updated\n---\nupdated body'));
  expect(screen.getByRole('heading').textContent).toBe('New: title');
  expect(await screen.findByRole('heading', { name: 'Updated' })).toBeTruthy();
  expect(screen.getByText(/updated body/)).toBeTruthy();
  view.rerender(preview('---\ntitle: "unfinished\n---\nbody'));
  expect(await screen.findByRole('heading', { name: 'page' })).toBeTruthy();
});

it.each([
  ['summary: &name Example\ntitle: *name', 'Example'],
  ['title： 机器学习：概览\ntags: []', '机器学习：概览'],
  ['summary: &name [*name]\ntitle: *name', 'page'],
  ['title: *missing', 'page'],
  ['title: "半角: 中文："', '半角: 中文：'],
])('解析预览标题时仅解析标量别名并兼容服务端可修复的分隔符 %s', (header, title) => {
  const source = '---\n' + header + '\n---\nBody：不能改动';
  render(<DeferredEditorPreview source={source} slug="page" />);
  expect(screen.getByRole('heading').textContent).toBe(title);
  expect(screen.getByText(/Body：不能改动/).textContent).toBe(source);
});
