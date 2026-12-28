import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Children, isValidElement } from 'react';
import { readingVersion } from '@/server/reading-path/body-version';

vi.mock('@/components/wiki/wiki-reading-view', () => ({ default: () => null }));
vi.mock('@/components/subjects/page-subject-sync', () => ({ PageSubjectSync: () => null }));
vi.mock('@/components/wiki/retitle-notice', () => ({ RetitleNotice: () => null }));
vi.mock('@/lib/i18n/server', () => ({ getServerI18n: vi.fn() }));
vi.mock('next/navigation', () => ({
  permanentRedirect: (href: string) => {
    throw new Error(href);
  },
}));
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'reading-page-'));
  vi.stubEnv('VAULT_PATH', join(dir, 'vault'));
  vi.stubEnv('DATABASE_PATH', join(dir, 'wiki.db'));
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('服务端将真实主题、正文版本和明确续读意图交给阅读器，元页不记录，路线基于已有文件', async () => {
  const { getBySlug } = await import('@/server/db/repos/subjects-repo');
  const subject = getBySlug('general')!;
  const { writeVaultFiles } = await import('@/server/wiki/wiki-store');
  const { indexTouchedPages } = await import('@/server/wiki/indexer');
  const { buildReadingPathEntry } = await import('@/server/reading-path/store');
  const { default: Page } = await import('../page');
  const path = buildReadingPathEntry('general', ['a', 'b'], false);
  writeVaultFiles([
    { path: 'wiki/general/a.md', content: 'Hello\n' },
    { path: 'wiki/general/b.md', content: 'World\n' },
    { path: 'wiki/general/index.md', content: 'Index\n' },
    { path: path.path, content: path.content! },
  ]);
  indexTouchedPages(subject.id, ['a', 'b', 'index']);
  const props = async (slug: string, resume?: string) => {
    const result = await Page({
      params: Promise.resolve({ slug: [slug] }),
      searchParams: Promise.resolve({ s: 'general', resume }),
    });
    const view = Children.toArray(result.props.children).at(-1);
    if (!isValidElement<{ reading?: unknown; footer?: unknown }>(view)) throw new Error('missing reader');
    return view.props;
  };
  expect((await props('a', '1')).reading).toEqual({
    subjectId: subject.id,
    bodyVersion: readingVersion('Hello\n'),
    resume: true,
  });
  expect((await props('a')).reading).toMatchObject({ resume: false });
  expect(await props('a')).toMatchObject({ sourceVersion: readingVersion('Hello\n') });
  expect((await props('a')).footer).toMatchObject({ next: { slug: 'b', minutes: 1 } });
  expect((await props('index', '1')).reading).toBeUndefined();
});

it('服务端交付目录和单份正文，metadata 与页面在同一请求按 slug 和主题复用定位', async () => {
  // Vitest 没有 RSC dispatcher。为单次请求模拟 cache，验证接线和缓存参数。
  vi.doMock('react', async (original) => ({
    ...await original<typeof import('react')>(),
    cache: (fn: (...args: string[]) => unknown) => {
      const values = new Map<string, unknown>();
      return (...args: string[]) => {
        const key = JSON.stringify(args);
        if (!values.has(key)) values.set(key, fn(...args));
        return values.get(key);
      };
    },
  }));
  try {
    const { getBySlug, create } = await import('@/server/db/repos/subjects-repo');
    const subject = getBySlug('general')!;
    const { writeVaultFiles } = await import('@/server/wiki/wiki-store');
    const { indexTouchedPages } = await import('@/server/wiki/indexer');
    const locate = vi.spyOn(await import('@/server/wiki/locate-page'), 'locatePage');
    const { default: Page, generateMetadata } = await import('../page');
    const content = '## Intro\n\n### Intro\n';
    writeVaultFiles([{ path: 'wiki/general/target.md', content }]);
    indexTouchedPages(subject.id, ['target']);
    const route = () => ({
      params: Promise.resolve({ slug: ['target'] }),
      searchParams: Promise.resolve({ s: 'general' }),
    });
    const [, result] = await Promise.all([generateMetadata(route()), Page(route())]);
    const view = Children.toArray(result.props.children).at(-1);
    if (!isValidElement(view)) throw new Error('missing reader');
    expect.soft(locate).toHaveBeenCalledTimes(1);
    const other = create({ slug: 'other', name: 'Other' });
    writeVaultFiles([{ path: 'wiki/other/target.md', content: 'Second' }]);
    indexTouchedPages(other.id, ['target']);
    const metadata = await generateMetadata({ ...route(), searchParams: Promise.resolve({ s: 'other' }) });
    expect(metadata.title).toContain('— Other');
    expect(locate).toHaveBeenCalledTimes(2);
    expect.soft(view.props).not.toHaveProperty('rawContent');
    expect(view.props).toMatchObject({
      content,
      headings: [{ depth: 2, id: 'intro', text: 'Intro' }, { depth: 3, id: 'intro-2', text: 'Intro' }],
    });
  } finally {
    vi.doUnmock('react');
    vi.restoreAllMocks();
  }
});

it('仅传递正文里已确认的本主题隐式目标，标题来自真实目录，不改变正文版本', async () => {
  const { getBySlug } = await import('@/server/db/repos/subjects-repo');
  const subject = getBySlug('general')!;
  const { writeVaultFiles } = await import('@/server/wiki/wiki-store');
  const { indexTouchedPages } = await import('@/server/wiki/indexer');
  const { default: Page } = await import('../page');
  const body = '## 参见 [[cold-start]]\n\n[[missing]] [[other:topic]] [[alias-item|自选]]';
  writeVaultFiles([
    { path: 'wiki/general/a.md', content: body },
    { path: 'wiki/general/cold-start.md', content: '---\ntitle: 冷启动\n---\n正文' },
    { path: 'wiki/general/topic.md', content: '---\ntitle: 其他话题\n---\n正文' },
    { path: 'wiki/general/alias-item.md', content: '---\ntitle: 本地条目\n---\n正文' },
  ]);
  indexTouchedPages(subject.id, ['a', 'cold-start', 'topic', 'alias-item']);
  const result = await Page({ params: Promise.resolve({ slug: ['a'] }), searchParams: Promise.resolve({ s: 'general' }) });
  const view = Children.toArray(result.props.children).at(-1);
  if (!isValidElement<{ slugTitles?: unknown; headings?: unknown; content: string }>(view)) throw new Error('missing reader');
  expect(view.props.slugTitles).toEqual({ 'cold-start': '冷启动' });
  expect(view.props.headings).toEqual([{ depth: 2, id: '参见-cold-start', text: '参见 冷启动' }]);
  expect(view.props.content).toBe(body);
});

it('阅读首屏不给客户端传递未使用的原始来源字段，保留可编辑原稿', async () => {
  const { getBySlug } = await import('@/server/db/repos/subjects-repo');
  const subject = getBySlug('general')!;
  const { writeVaultFiles, readPageInSubject } = await import('@/server/wiki/wiki-store');
  const { indexTouchedPages } = await import('@/server/wiki/indexer');
  const { default: Page } = await import('../page');
  const raw = 'https://example.org/guide?token=private';
  writeVaultFiles([{ path: 'wiki/general/report.md', content: '---\ntitle: 报告\nsources:\n  - ' + raw + '\n---\n正文' }]);
  indexTouchedPages(subject.id, ['report']);
  const result = await Page({ params: Promise.resolve({ slug: ['report'] }), searchParams: Promise.resolve({ s: 'general' }) });
  const view = Children.toArray(result.props.children).at(-1);
  if (!isValidElement<{ content: string; sourceCount: number }>(view)) throw new Error('missing reader');
  expect(view.props.content).toBe('正文');
  expect(view.props.sourceCount).toBe(0);
  expect(view.props).not.toHaveProperty('sources');
  expect(readPageInSubject(subject.slug, 'report')?.frontmatter.sources).toEqual([raw]);
});
