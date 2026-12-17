// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { IngestLiveView } from '../ingest-live-view';

afterEach(cleanup);
it.each([true, false])('停止或失败后最后一个已到达的阶段不再转动，取消标识为 %s', (cancelled) => {
  const { container } = render(
    <IngestLiveView
      jobId="job"
      sourceName="article.md"
      status="failed"
      cancelled={cancelled}
      events={[
        { type: 'ingest:parsing', data: { message: 'Parsed' } },
        { type: 'ingest:planning', data: { message: 'Planning' } },
        { type: cancelled ? 'job:cancelled' : 'job:failed', data: {} },
      ]}
      latestMessage={cancelled ? 'Cancelled' : 'Connection lost'}
      reused={false}
      onBackground={vi.fn()}
      inline
    />,
  );
  expect(container.querySelector('.animate-spin')).toBeNull();
  expect(container.querySelector('.ig-caret')).toBeNull();
  expect(screen.queryAllByText(/^running$/i)).toHaveLength(0);
  if (cancelled) expect(screen.queryByText('Failed')).toBeNull();
  else expect(screen.getAllByText('Failed').length).toBeGreaterThan(0);
});

it('已完成的事件流只展示持久化里程碑，不把结束连接的 final 再渲染成一条日志', () => {
  render(
    <IngestLiveView
      jobId="job"
      sourceName="article.md"
      status="completed"
      events={[
        { id: 'event-1', type: 'ingest:committing', data: { message: 'Saving pages' } },
        { id: 'event-2', type: 'job:completed', data: { message: 'Pages saved' } },
        { id: 'final', type: 'job:completed', data: { status: 'completed', resultJson: '{}' } },
      ]}
      latestMessage="Pages saved"
      reused={false}
      onBackground={vi.fn()}
      inline
    />,
  );
  expect(screen.getByText('Saving pages')).toBeTruthy();
  expect(screen.getAllByText('Pages saved')).toHaveLength(1);
  expect(screen.queryByText('job:completed')).toBeNull();
});
