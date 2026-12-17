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
