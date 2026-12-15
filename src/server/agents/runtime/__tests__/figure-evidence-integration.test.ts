import { afterEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { AgentContext } from '../../types';

const draft = [
  '---', 'title: 长度换算', 'tags: []', 'sources: []', '---', '',
  '一百米的跑道。', '', '~~~figure', 'caption: 跑道等分',
  'fallback: 一百米分成十等份时，每份十米。', 'why: 看清分段与整体的对应。',
  '---', '- 十个等宽色块，左右排列，之间留白。', '~~~', '', '核对单位。',
].join('\n');

// 可重复的几何样本。按图片中线计数，避免把预置答案当成视觉核查。
async function draw(n: number) {
  const bars = Array.from({ length: n }, (_, i) =>
    `<rect x="${44 + i * 70}" y="72" width="64" height="72" fill="${i % 2 ? '#235a86' : '#067366'}"/>`);
  const svg = `<svg width="782" height="210" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="white"/>${bars.join('')}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function countBars(bytes: Uint8Array) {
  const { data, info } = await sharp(bytes).greyscale().raw().toBuffer({ resolveWithObject: true });
  const start = Math.floor(info.height / 2) * info.width;
  const row = data.subarray(start, start + info.width);
  return Array.from(row).filter((value, i) => value < 160 && (!i || row[i - 1] >= 160)).length;
}

let root: string;
afterEach(() => {
  vi.unstubAllEnvs();
  if (root) rmSync(root, { recursive: true, force: true });
  vi.resetModules();
});

it.each([10, 9, 0])('实图 %i 格经过核查与提交，读回 Wiki、索引和 Git 一致', async n => {
  root = mkdtempSync(join(tmpdir(), 'weftwise-diagram-'));
  const vault = join(root, 'vault');
  vi.stubEnv('VAULT_PATH', vault);
  vi.stubEnv('DATABASE_PATH', join(root, 'wiki.db'));
  vi.resetModules();
  const { ensureVaultRepo } = await import('../../../git/git-service');
  const { getFallbackSubject } = await import('../../../db/repos/subjects-repo');
  const { enqueueJob } = await import('../../../db/repos/jobs-repo');
  const { getRawDb } = await import('../../../db/client');
  const { generateCheckedFigure, toCheckImage, toStoredImage } = await import('../../tools/builtin/checked-figure');
  const { resolveFigureSlotsForPage } = await import('../figure-slot-resolver');
  const { commitPending } = await import('../commit-pending');
  await ensureVaultRepo();
  const subject = getFallbackSubject()!;
  const ctx = {
    subject, job: enqueueJob('ingest', {}, subject.id), emit: vi.fn(), cancelled: () => false,
    pending: { entries: [] }, committed: { value: false },
  } as unknown as AgentContext;
  const measured: number[] = [];
  const generate = vi.fn(async () => ({ bytes: await draw(n) }));
  const content = await resolveFigureSlotsForPage({
    ctx, slug: 'track', draft,
    generate: input => generateCheckedFigure(input, {
      generate, toCheckImage, toStoredImage, isCheckConfigured: () => n > 0,
      check: async ({ image }) => {
        const bars = await countBars(image.data);
        measured.push(bars);
        return bars === 10 ? { ok: true, problems: [] } : { ok: false, problems: ['色块数量不符'] };
      },
    }),
  });
  if (n > 0) expect(new Set(measured)).toEqual(new Set([n]));
  else expect(measured).toEqual([]);
  const path = `wiki/${subject.slug}/track.md`;
  await commitPending(ctx, [{ action: 'create', path, content }]);
  const read = (file: string) => {
    const bytes = readFileSync(join(vault, file));
    expect(execFileSync('git', ['show', 'HEAD:' + file], { cwd: vault })).toEqual(bytes);
    return bytes;
  };
  const article = read(path).toString('utf8');
  expect(article).toContain('核对单位。');
  expect(article).not.toMatch(/~~~figure|色块|why:/);
  expect(getRawDb().prepare('SELECT path FROM pages WHERE subject_id = ? AND slug = ?')
    .get(subject.id, 'track')).toEqual({ path });
  if (n === 10) {
    expect(ctx.pending.entries).toHaveLength(1);
    const asset = ctx.pending.entries[0].path;
    expect(article).toContain('/api/' + asset);
    expect(await countBars(read(asset))).toBe(10);
  } else {
    expect(ctx.pending.entries).toHaveLength(0);
    expect(article).toContain('每份十米');
    expect(article).not.toContain('/api/assets/');
    if (!n) expect(generate).not.toHaveBeenCalled();
  }
});
