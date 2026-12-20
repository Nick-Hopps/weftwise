// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { IngestLiveView } from '../ingest-live-view';
import type { IngestPreview } from '@/lib/contracts';
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});
const pages = ['a', 'b'].map((slug) => ({
  slug,
  title: slug.toUpperCase(),
  summary: 'plan',
  update: false,
  stage: 'sections' as const,
  saved: 1,
  total: 3,
}));
const preview: IngestPreview = {
  pages,
  selected: 'b',
  body: '## First\nvisible draft',
  headings: ['First', 'Second', 'Third'],
  links: [],
  sources: [{ name: 'original', text: 'source text', matched: true }],
  images: [],
  status: 'running',
  attempt: 1,
};
const props = {
  jobId: 'j',
  sourceName: 'data.md',
  subjectId: 'sid',
  subjectSlug: 'ml',
  status: 'streaming' as const,
  preview,
  events: [
    { type: 'ingest:planning', data: { data: { augment: false } } },
    { type: 'ingest:section', data: { data: { slug: 'b', index: 0, total: 3 } } },
  ],
  latestMessage: '',
  reused: false,
  onBackground: vi.fn(),
  inline: true,
  onSelect: vi.fn(),
  onCompare: vi.fn(),
};
it('选篇、对照、大纲、首读在刷新后恢复，跳过没有执行的增强阶段', () => {
  const { unmount } = render(<IngestLiveView {...props} />);
  expect(screen.queryByText('Verify')).toBeNull();
  expect(screen.getByText('visible draft')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Outline' }));
  expect(screen.getByText('Second')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Compare source' }));
  expect(screen.getByText('source text')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Read first' }));
  fireEvent.click(screen.getByRole('button', { name: /^A\b/ }));
  expect(props.onSelect).toHaveBeenCalledWith('a');
  unmount();
  render(
    <IngestLiveView
      {...props}
      status="completed"
      preview={{ ...preview, status: 'completed', pages: pages.map((p) => ({ ...p, stage: 'published' })) }}
    />,
  );
  expect(screen.getByRole('link', { name: /Start reading/ }).getAttribute('href')).toBe('/wiki/b?s=ml');
});
it('断线只重连，重试前的核查结论和失败提示不复用', () => {
  const reconnect = vi.fn();
  render(
    <IngestLiveView
      {...props}
      events={[
        { type: 'ingest:verify', data: { message: 'old verification' } },
        { type: 'job:retrying', data: {} },
      ]}
      status="failed"
      disconnected
      onReconnect={reconnect}
      onRetry={vi.fn()}
    />,
  );
  expect(screen.queryByText('old verification')).toBeNull();
  expect(screen.queryByText('Failed')).toBeNull();
  fireEvent.click(screen.getByText('Reconnect'));
  expect(reconnect).toHaveBeenCalledOnce();
});
it('仅有终态时不把没有日志的步骤画成完成，成稿缺失时回退到其他文章', () => {
  render(
    <IngestLiveView
      {...props}
      status="completed"
      events={[{ id: 'final', type: 'job:completed', data: {} }]}
      preview={undefined}
      articles={[{ title: 'C', href: '/wiki/c?s=ml' }]}
    />,
  );
  expect(screen.queryByText('Verify')).toBeNull();
  expect(screen.getByRole('link', { name: 'Start reading' }).getAttribute('href')).toBe('/wiki/c?s=ml');
});

it('保存配图后只通过当前任务取图，选文后可看到本篇自检范围', () => {
  const fig = '/api/assets/ml/image.webp';
  const events = [{ type: 'ingest:verify', data: { data: { slug: 'b', outcome: 'self' } } }];
  render(
    <IngestLiveView
      {...props}
      events={events}
      preview={{ ...preview, images: [fig], body: '![diagram](' + fig + ')' }}
    />,
  );
  const src = screen.getByAltText('diagram').getAttribute('src')!;
  expect(src).toContain('/api/jobs/j/preview?subjectId=sid&slug=b&asset=image.webp');
  expect(screen.getByRole('article').textContent).toMatch(/self.check/i);
});

it('停在小节大纲时，整篇初稿和增强稿替换临时大纲', () => {
  const { rerender } = render(<IngestLiveView {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Outline' }));
  const draft: IngestPreview = {
    ...preview,
    pages: pages.map((p) => ({ ...p, total: 0, saved: 0, stage: 'draft' })),
    headings: [],
    body: '## Revised\ntext',
  };
  rerender(<IngestLiveView {...props} preview={draft} />);
  expect(screen.getByRole('button', { name: 'Revised' })).toBeTruthy();
  rerender(<IngestLiveView {...props} preview={{ ...draft, body: '## Enhanced\nmore' }} />);
  expect(screen.getByRole('button', { name: 'Enhanced' })).toBeTruthy();
});
it('完成快照的空目录优先于晚到的旧结果，首读不会回到已删除的文章', () => {
  render(
    <IngestLiveView
      {...props}
      status="completed"
      articles={[{ title: 'Gone', href: '/wiki/gone?s=ml' }]}
      preview={{ ...preview, pages: [], status: 'completed', selected: null }}
    />,
  );
  expect(screen.queryByRole('link', { name: 'Start reading' })).toBeNull();
});
it('历史任务未证明执行的可选阶段不补绿色勾', () => {
  render(
    <IngestLiveView
      {...props}
      status="completed"
      events={[
        { type: 'ingest:planning', data: {} },
        { type: 'ingest:committing', data: {} },
      ]}
    />,
  );
  expect(screen.queryByText('Verify')).toBeNull();
  expect(screen.queryByText('Enrich')).toBeNull();
});
it('手动续跑显示排队，自动重试单独标注', () => {
  const { rerender } = render(
    <IngestLiveView {...props} events={[{ type: 'job:retrying', data: { data: { manual: true } } }]} />,
  );
  expect(screen.queryByText(/automatically/i)).toBeNull();
  expect(screen.getByRole('status').textContent).toMatch(/queued/i);
  rerender(<IngestLiveView {...props} events={[{ type: 'job:retrying', data: { data: { attempt: 1 } } }]} />);
  expect(screen.getByRole('status').textContent).toMatch(/automatically/i);
});

it('只为本次实际复用的核查稿恢复未核查提示，URL 重抓和改稿均切断继承', () => {
  const earlier = { type: 'ingest:verify', data: { data: { slug: 'b', outcome: 'unverified' } } };
  const start = { type: 'ingest:start', data: {} };
  const reused = { type: 'ingest:reused', data: { data: { slug: 'b', stage: 'verifier-page' } } };
  const { rerender } = render(<IngestLiveView {...props} events={[earlier, start, reused]} />);
  expect(screen.getByRole('article').textContent).toContain('No usable verification');
  for (const boundary of [
    { type: 'ingest:url-refreshed', data: {} },
    { type: 'ingest:saved', data: { data: { slug: 'b', stage: 'writer-page' } } },
  ]) {
    rerender(<IngestLiveView {...props} events={[earlier, boundary, start, reused]} />);
    expect(screen.getByRole('article').textContent).not.toContain('No usable verification');
  }
});
it('保存配图不能结束增强状态', () => {
  const events = [
    { type: 'ingest:working', data: { data: { slug: 'b', stage: 'enricher-page' } } },
    { type: 'ingest:saved', data: { data: { slug: 'b', stage: 'figure-page' } } },
  ];
  render(
    <IngestLiveView
      {...props}
      events={events}
      preview={{ ...preview, pages: pages.map((p) => ({ ...p, stage: 'illustrated', total: 0, saved: 0 })) }}
    />,
  );
  expect(screen.getByRole('button', { name: 'B · Enriching' })).toBeTruthy();
});

it('仅 Bearer 的预览图片带认证头，卸载释放对象地址', async () => {
  const request = vi.fn().mockResolvedValue(new Response('image', { headers: { 'content-type': 'image/webp' } }));
  vi.stubEnv('NEXT_PUBLIC_WIKI_API_KEY', 'test-only');
  vi.stubGlobal('fetch', request);
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:diagram';
      static revokeObjectURL = revoke;
    },
  );
  try {
    const fig = '/api/assets/ml/image.webp';
    const { unmount } = render(
      <IngestLiveView {...props} preview={{ ...preview, images: [fig], body: '![diagram](' + fig + ')' }} />,
    );
    await vi.waitFor(() => expect(screen.getByAltText('diagram').getAttribute('src')).toBe('blob:diagram'));
    expect(request.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer test-only');
    unmount();
    expect(revoke).toHaveBeenCalledWith('blob:diagram');
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

it('重领后启动前失败，预览轮次不匹配时不展示上一轮小节与阶段', () => {
  const events = [
    { type: 'ingest:start', data: {} },
    { type: 'ingest:planning', data: { data: { attempt: 1, augment: true } } },
    { type: 'ingest:section', data: { data: { heading: 'previous chapter' } } },
    { type: 'job:failed', data: { message: 'source missing' } },
  ];
  render(
    <IngestLiveView {...props} events={events} status="failed" latestMessage="source missing"
      preview={{ ...preview, attempt: 2, status: 'failed', pages: [], selected: null, body: '' }} />,
  );
  expect(screen.getByRole('alert').textContent).toContain('source missing');
  expect(screen.queryByText(/previous chapter/)).toBeNull();
  expect(document.querySelectorAll('.studio-phases .lucide-check')).toHaveLength(0);
});

it('失败时预览读取失败也不以孤立小节作为当前进度', () => {
  render(
    <IngestLiveView
      {...props}
      status="failed"
      preview={undefined}
      previewError
      latestMessage="source missing"
      events={[
        { type: 'ingest:section', data: { data: { heading: 'orphaned' } } },
        { type: 'job:failed', data: { message: 'source missing' } },
      ]}
    />,
  );
  expect(screen.getByRole('alert').textContent).toContain('source missing');
  expect(screen.queryByText(/orphaned/)).toBeNull();
});
