// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { Suspense } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WenkaiFont } from '../providers';

// App Router 的动态组件通过 React.lazy 把加载失败交给最近的错误边界。
vi.mock('next/dynamic', async () => ({ default: (await import('react')).lazy }));
const failed = vi.hoisted(() => vi.fn());
vi.mock('../wenkai-font', () => {
  failed();
  throw new Error('Loading font chunk failed');
});

afterEach(cleanup);

it('文楷分包下载失败时，根布局仍能显示正文和操作入口', async () => {
  render(
    <Suspense fallback={<p>加载中</p>}>
      <WenkaiFont />
      <main>正文<button>打开设置</button></main>
    </Suspense>,
  );
  expect(await screen.findByRole('button', { name: '打开设置' })).toBeTruthy();
  expect(screen.getByRole('main').textContent).toContain('正文');
  expect(failed).toHaveBeenCalledOnce();
});
