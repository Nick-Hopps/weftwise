/**
 * ZIP 导入的数学定界符归一。
 *
 * ZIP 导入是**唯一绕过 Saga `createChangeset`** 的正文写入路径（裸 `fs.writeFileSync`），
 * 所以落库侧不变量在这里要单独接一次。
 * 见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md`。
 *
 * 真实临时 vault git 仓库 + 真实临时 SQLite，同 `subject-archive.test.ts`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { SUBJECT_ARCHIVE_FORMAT_VERSION } from '@/server/subjects/subject-archive-core';

let vaultDir: string;
let dbDir: string;
let prevVaultPath: string | undefined;
let prevDbPath: string | undefined;

beforeEach(() => {
  vaultDir = mkdtempSync(join(tmpdir(), 'archive-math-vault-'));
  dbDir = mkdtempSync(join(tmpdir(), 'archive-math-db-'));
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

const MATH_PAGE = [
  '---',
  'title: Matrix',
  "created: '2026-01-01T00:00:00.000Z'",
  "updated: '2026-01-01T00:00:00.000Z'",
  'tags: []',
  'sources: []',
  '---',
  '',
  '一个 \\(m\\times n\\) 实矩阵写作',
  '',
  '\\[',
  'A=(a_{ij})',
  '\\]',
  '',
  '其中 \\(i\\) 是行下标。',
  '',
  '$$\\begin{aligned}',
  'a&=1',
  '\\end{aligned}$$',
].join('\n');

/** 原始 raw 文档：不是 wiki 正文，导入必须逐字节保留。 */
const RAW_DOC = '# 原稿\n\n作者写的 \\(x\\) 原样保留。\n';

function buildArchive(page = MATH_PAGE): Buffer {
  const zip = new AdmZip();
  zip.addFile(
    'manifest.json',
    Buffer.from(
      JSON.stringify({
        formatVersion: SUBJECT_ARCHIVE_FORMAT_VERSION,
        exportedAt: '2026-01-01T00:00:00.000Z',
        subject: { slug: 'imported', name: 'Imported', description: '', augmentationLevel: 'standard' },
      }),
    ),
  );
  zip.addFile('wiki/matrix.md', Buffer.from(page));
  zip.addFile('raw/doc.md', Buffer.from(RAW_DOC));
  return zip.toBuffer();
}

async function setup() {
  const { ensureVaultRepo } = await import('@/server/git/git-service');
  const archive = await import('@/server/subjects/subject-archive');
  await ensureVaultRepo();
  return archive;
}

describe('importSubjectArchive —— 数学定界符归一', () => {
  it('wiki 正文的 \\(…\\) / \\[…\\] 落盘前归一', async () => {
    const { importSubjectArchive } = await setup();
    const { subject } = await importSubjectArchive(buildArchive());

    const written = readFileSync(join(vaultDir, 'wiki', subject.slug, 'matrix.md'), 'utf8');
    expect(written).toContain('一个 $m\\times n$ 实矩阵');
    expect(written).toContain('$$\nA=(a_{ij})\n$$');
    expect(written).toContain('其中 $i$ 是行下标。');
    expect(written).not.toMatch(/\\[[(]/);
  });

  it('跨行 $$ 围栏与内容同行（形态 A）落盘前重铺为独占行', async () => {
    const { importSubjectArchive } = await setup();
    const { subject } = await importSubjectArchive(buildArchive());

    const written = readFileSync(join(vaultDir, 'wiki', subject.slug, 'matrix.md'), 'utf8');
    expect(written).toContain('$$\n\\begin{aligned}\na&=1\n\\end{aligned}\n$$');
    expect(written).not.toContain('$$\\begin');
    expect(written).not.toContain('\\end{aligned}$$');
  });

  it('raw/ 下的原始文档逐字节不动', async () => {
    const { importSubjectArchive } = await setup();
    const { subject } = await importSubjectArchive(buildArchive());

    expect(readFileSync(join(vaultDir, 'raw', subject.slug, 'doc.md'), 'utf8')).toBe(RAW_DOC);
  });

  it('导入时保留 CRLF 块中的完整数值、行尾和后文', async () => {
    const { importSubjectArchive } = await setup();
    const page = MATH_PAGE + '\n\n\\[\r\n-1.5\\%\r\n\\]\r\n\r\n结论';
    const { subject } = await importSubjectArchive(buildArchive(page));
    const written = readFileSync(join(vaultDir, 'wiki', subject.slug, 'matrix.md'), 'utf8');
    expect(written).toContain('$$\r\n-1.5\\%\r\n$$\r\n\r\n结论');
  });
});

it('导入带语言标记的页头和标题下的缩进代码，只转换后文', async () => {
  const { importSubjectArchive } = await setup();
  const start = MATH_PAGE.split('---\n\n')[0].replace(/^---\n/, '--- yaml\n').replace('title: Matrix', "title: 'Matrix \\(old\\)'");
  const page = start + '---\n\n标题\n===\n    示例 \\(code\\)\n\n正文 \\(new\\)';
  const { subject } = await importSubjectArchive(buildArchive(page));
  const written = readFileSync(join(vaultDir, 'wiki', subject.slug, 'matrix.md'), 'utf8');
  expect(written).toBe(page.replace('\\(new\\)', '$new$'));
});
