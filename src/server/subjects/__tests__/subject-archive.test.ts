/**
 * Subject 导出/导入 round-trip 集成测试。
 * 真实临时 vault git 仓库 + 真实临时 SQLite（同 recovery.test.ts 做法）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';

let vaultDir: string;
let dbDir: string;
let prevVaultPath: string | undefined;
let prevDbPath: string | undefined;

beforeEach(() => {
  vaultDir = mkdtempSync(join(tmpdir(), 'archive-vault-'));
  dbDir = mkdtempSync(join(tmpdir(), 'archive-db-'));
  prevVaultPath = process.env.VAULT_PATH;
  prevDbPath = process.env.DATABASE_PATH;
  process.env.VAULT_PATH = vaultDir;
  process.env.DATABASE_PATH = join(dbDir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.VAULT_PATH = prevVaultPath;
  process.env.DATABASE_PATH = prevDbPath;
  rmSync(vaultDir, { recursive: true, force: true });
  rmSync(dbDir, { recursive: true, force: true });
});

const PAGE = (title: string) =>
  [
    '---',
    `title: ${title}`,
    "created: '2026-01-01T00:00:00.000Z'",
    "updated: '2026-01-01T00:00:00.000Z'",
    'tags: [demo]',
    'sources: []',
    '---',
    '',
    `${title} 正文，引用 [[index]]。`,
  ].join('\n');

async function setup() {
  const { ensureVaultRepo } = await import('@/server/git/git-service');
  const subjectsRepo = await import('@/server/db/repos/subjects-repo');
  const pagesRepo = await import('@/server/db/repos/pages-repo');
  const sourcesRepo = await import('@/server/db/repos/sources-repo');
  const { indexTouchedPages } = await import('@/server/wiki/indexer');
  const archive = await import('@/server/subjects/subject-archive');
  await ensureVaultRepo();
  return { subjectsRepo, pagesRepo, sourcesRepo, indexTouchedPages, ...archive };
}

/** 造一个带 2 页、1 源侧车、1 资产的 subject，并建立索引。 */
function seedVault(slug: string) {
  const wiki = join(vaultDir, 'wiki', slug);
  const raw = join(vaultDir, 'raw', slug);
  const assets = join(vaultDir, 'assets', slug);
  const sidecars = join(vaultDir, '.llm-wiki', 'sources', slug);
  mkdirSync(wiki, { recursive: true });
  mkdirSync(raw, { recursive: true });
  mkdirSync(assets, { recursive: true });
  mkdirSync(sidecars, { recursive: true });
  writeFileSync(join(wiki, 'index.md'), PAGE('Index'));
  writeFileSync(join(wiki, 'alpha.md'), PAGE('Alpha'));
  writeFileSync(join(raw, 'doc.md'), '# 原始文档');
  writeFileSync(join(assets, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(
    join(sidecars, 'src-1.json'),
    JSON.stringify({
      id: 'src-1',
      filename: 'doc.md',
      contentHash: 'hash-1',
      parsedAt: '2026-01-01T00:00:00.000Z',
      metadataJson: '{}',
      linkedPages: ['alpha'],
    }),
  );
}

describe('export → import round-trip', () => {
  it('长网页的完整正文随侧车往返，恢复 SQLite 展示字段时不复制正文', async () => {
    const { subjectsRepo, sourcesRepo, exportSubjectArchive, importSubjectArchive } = await setup();
    const origin = subjectsRepo.create({ slug: 'long-web', name: 'Web' });
    seedVault(origin.slug);
    const sidecar = {
      id: 'page-long', kind: 'url', filename: 'article.html', contentHash: 'abc',
      originUrl: 'https://example.org/a', title: '试验', readerText: 'a'.repeat(119_999),
      readerTextTruncated: true, readerTextTail: '🧮 结论 0.0047',
      chunks: [{ id: 'c0', text: '正文片段' }], linkedPages: ['alpha'],
    };
    const metadataPath = (slug: string) => join(vaultDir, '.llm-wiki', 'sources', slug, sidecar.id + '.json');
    writeFileSync(metadataPath(origin.slug), JSON.stringify(sidecar));
    const { subject } = await importSubjectArchive(exportSubjectArchive(origin), { slugOverride: 'copy-web' });
    const cached = sourcesRepo.getSource(sidecar.id)!;
    expect(cached.subjectId).toBe(subject.id);
    expect(JSON.parse(cached.metadataJson)).toMatchObject({ kind: 'url', title: '试验', originUrl: sidecar.originUrl });
    expect(cached.metadataJson).not.toMatch(/readerText|chunks|结论/);
    expect(JSON.parse(readFileSync(metadataPath(subject.slug), 'utf8'))).toMatchObject(sidecar);
  });

  it('导入为新 slug 后页面/来源/资产与原 subject 一致', async () => {
    const { subjectsRepo, pagesRepo, sourcesRepo, indexTouchedPages, exportSubjectArchive, importSubjectArchive } =
      await setup();
    const original = subjectsRepo.create({ slug: 'origin', name: 'Origin', description: 'd' });
    seedVault('origin');
    indexTouchedPages(original.id, ['index', 'alpha']);

    const buffer = exportSubjectArchive(original);
    const zip = new AdmZip(buffer);
    const names = zip.getEntries().map((e) => e.entryName).sort();
    expect(names).toContain('manifest.json');
    expect(names).toContain('wiki/index.md');
    expect(names).toContain('sources/src-1.json');
    expect(names).toContain('assets/pic.png');

    const { subject, stats } = await importSubjectArchive(buffer, { slugOverride: 'copy' });
    expect(subject.slug).toBe('copy');
    expect(subject.name).toBe('Origin');
    expect(stats).toEqual({ pages: 2, sources: 1, assets: 1 });

    // 页面索引一致
    const pages = pagesRepo.getAllPages(subject.id).map((p) => p.slug).sort();
    expect(pages).toEqual(['alpha', 'index']);
    // 侧车恢复 sources + page_sources
    expect(sourcesRepo.getSourcesForPage(subject.id, 'alpha').map((s) => s.id)).toEqual(['src-1']);
    // 文件落到新 slug 目录
    expect(existsSync(join(vaultDir, 'wiki', 'copy', 'alpha.md'))).toBe(true);
    expect(readFileSync(join(vaultDir, 'assets', 'copy', 'pic.png'))).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
    // FTS 可搜索
    expect(pagesRepo.searchPages(subject.id, 'Alpha').length).toBeGreaterThan(0);
  });

  it('学习路线清单随归档往返，落到新 slug 路径并进入导入 commit', async () => {
    const { subjectsRepo, indexTouchedPages, exportSubjectArchive, importSubjectArchive } = await setup();
    const original = subjectsRepo.create({ slug: 'rp-origin', name: 'RP Origin' });
    seedVault('rp-origin');
    const orderDir = join(vaultDir, '.llm-wiki', 'reading-path', 'rp-origin');
    mkdirSync(orderDir, { recursive: true });
    writeFileSync(join(orderDir, 'order.json'), '{"version":1,"order":["alpha","index"]}');
    indexTouchedPages(original.id, ['index', 'alpha']);

    const buffer = exportSubjectArchive(original);
    expect(new AdmZip(buffer).getEntries().map((e) => e.entryName)).toContain('reading-path/order.json');

    await importSubjectArchive(buffer, { slugOverride: 'rp-copy' });
    const imported = join(vaultDir, '.llm-wiki', 'reading-path', 'rp-copy', 'order.json');
    expect(readFileSync(imported, 'utf8')).toBe('{"version":1,"order":["alpha","index"]}');
    const { simpleGit } = await import('simple-git');
    const tracked = await simpleGit(vaultDir).raw(['ls-files', '.llm-wiki/reading-path/rp-copy']);
    expect(tracked.trim()).toBe('.llm-wiki/reading-path/rp-copy/order.json');
  });

  it('归档不含学习路线清单时导入 commit 照常成功（不把不存在的路径交给暂存）', async () => {
    const { subjectsRepo, indexTouchedPages, exportSubjectArchive, importSubjectArchive } = await setup();
    const original = subjectsRepo.create({ slug: 'no-rp', name: 'No RP' });
    seedVault('no-rp');
    indexTouchedPages(original.id, ['index', 'alpha']);
    const { subject } = await importSubjectArchive(exportSubjectArchive(original), { slugOverride: 'no-rp-copy' });
    const { list } = await import('@/server/jobs/queue');
    expect(list({ type: 'subject-description' }).map(job => job.subjectId)).toEqual([subject.id]);
    const { simpleGit } = await import('simple-git');
    const tracked = await simpleGit(vaultDir).raw(['ls-files', 'wiki/no-rp-copy']);
    expect(tracked).toContain('wiki/no-rp-copy/alpha.md');
  });

  it('slug 冲突抛 SubjectError 且零落盘', async () => {
    const { subjectsRepo, exportSubjectArchive, importSubjectArchive } = await setup();
    const original = subjectsRepo.create({ slug: 'origin', name: 'Origin' });
    seedVault('origin');
    const buffer = exportSubjectArchive(original);

    await expect(importSubjectArchive(buffer)).rejects.toMatchObject({ code: 'slug-conflict' });
    expect(subjectsRepo.listSubjects().map((s) => s.slug)).not.toContain('origin-copy');
  });

  it('路径穿越 entry 被拒绝且不创建 subject', async () => {
    const { subjectsRepo, importSubjectArchive } = await setup();
    const zip = new AdmZip();
    zip.addFile(
      'manifest.json',
      Buffer.from(
        JSON.stringify({
          formatVersion: 1,
          exportedAt: 'x',
          subject: { slug: 'evil', name: 'Evil', description: '', augmentationLevel: 'standard' },
        }),
      ),
    );
    zip.addFile('wiki/../../escape.md', Buffer.from('pwn'));
    await expect(importSubjectArchive(zip.toBuffer())).rejects.toMatchObject({
      code: 'invalid-entry',
    });
    expect(subjectsRepo.getBySlug('evil')).toBeNull();
    expect(existsSync(join(vaultDir, '..', 'escape.md'))).toBe(false);
  });

  it('缺 manifest / 非 zip 拒绝', async () => {
    const { importSubjectArchive } = await setup();
    await expect(importSubjectArchive(Buffer.from('not a zip'))).rejects.toMatchObject({
      code: 'invalid-archive',
    });
    const zip = new AdmZip();
    zip.addFile('wiki/a.md', Buffer.from('x'));
    await expect(importSubjectArchive(zip.toBuffer())).rejects.toMatchObject({
      code: 'invalid-manifest',
    });
  });
});

it('新 ZIP 往返保留主题标识，旧清单缺省使用默认标识，不接受无效图标', async () => {
  const { subjectsRepo, exportSubjectArchive, importSubjectArchive } = await setup();
  const source = subjectsRepo.create({ slug: 'notebook', name: 'Notebook', icon: 'music', color: 'violet' });
  seedVault(source.slug);
  const bytes = exportSubjectArchive(source);
  const data = JSON.parse(new AdmZip(bytes).readAsText('manifest.json'));
  expect(data.subject).toMatchObject({ icon: 'music', color: 'violet' });
  const imported = await importSubjectArchive(bytes, { slugOverride: 'notes' });
  expect(imported.subject).toMatchObject({ icon: 'music', color: 'violet' });
  const archive = new AdmZip();
  data.subject.icon = 'not-allowed';
  archive.addFile('manifest.json', Buffer.from(JSON.stringify(data)));
  await expect(
    importSubjectArchive(archive.toBuffer(), { slugOverride: 'invalid-icon' }),
  ).rejects.toMatchObject({ code: 'invalid-manifest' });
  expect(subjectsRepo.getBySlug('invalid-icon')).toBeNull();
  delete data.subject.icon;
  delete data.subject.color;
  archive.updateFile('manifest.json', Buffer.from(JSON.stringify(data)));
  const legacy = await importSubjectArchive(archive.toBuffer(), { slugOverride: 'legacy' });
  expect(legacy.subject).toMatchObject({ icon: 'book', color: 'indigo' });
});

it('自动简介来源随 ZIP 往返，旧清单按手填读取', async () => {
  const { subjectsRepo, exportSubjectArchive, importSubjectArchive } = await setup();
  const source = subjectsRepo.create({ slug: 'auto', name: '自动' });
  seedVault(source.slug);
  subjectsRepo.saveGeneratedDescription(source.id, '音乐史');
  const profiles = await import('@/server/db/repos/profiles-repo');
  profiles.saveReaderSettings('local', { teachingStarts: [{ subjectId: source.id, startingPoint: '只学过钢琴' }] });
  const zip = exportSubjectArchive(subjectsRepo.getById(source.id)!);
  const { subject } = await importSubjectArchive(zip, { slugOverride: 'copied' });
  expect(subjectsRepo.getById(subject.id)).toMatchObject({ description: '音乐史', descriptionGenerated: true });
  expect(profiles.getTeachingStart('local', subject.id)).toBeUndefined();
  const legacy = new AdmZip(zip);
  expect(legacy.readAsText('manifest.json')).not.toContain('只学过钢琴');
  const manifest = JSON.parse(legacy.readAsText('manifest.json'));
  delete manifest.subject.descriptionGenerated;
  legacy.updateFile('manifest.json', Buffer.from(JSON.stringify(manifest)));
  const copy = await importSubjectArchive(legacy.toBuffer(), { slugOverride: 'legacy-desc' });
  expect(copy.subject.description).toBe('音乐史');
  expect(copy.subject.descriptionGenerated).toBeFalsy();
});
