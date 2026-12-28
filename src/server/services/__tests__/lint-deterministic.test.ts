import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let prevDb: string | undefined;
let prevVault: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lint-det-'));
  prevDb = process.env.DATABASE_PATH;
  prevVault = process.env.VAULT_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  process.env.VAULT_PATH = join(dir, 'vault'); // 空 vault → 无 frontmatter/stale 噪声
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = prevDb;
  process.env.VAULT_PATH = prevVault;
  rmSync(dir, { recursive: true, force: true });
});

const NOW = '2026-01-01T00:00:00Z';

function page(subjectId: string, slug: string) {
  return {
    subjectId,
    slug,
    title: slug.toUpperCase(),
    path: `${subjectId}/${slug}.md`,
    summary: '',
    contentHash: 'h',
    tags: [] as string[],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

async function setup() {
  const subjectsRepo = await import('@/server/db/repos/subjects-repo');
  const pagesRepo = await import('@/server/db/repos/pages-repo');
  const s = subjectsRepo.create({ slug: 's-lint', name: 'S' });
  const s2 = subjectsRepo.create({ slug: 's2-lint', name: 'S2' });

  pagesRepo.upsertPage(page(s.id, 'a'));
  pagesRepo.upsertPage(page(s.id, 'b'));
  pagesRepo.upsertPage(page(s.id, 'c'));

  // a → b（存在，正常）；a → ghost（不存在，broken）
  pagesRepo.setLinksForPage(s.id, 'a', [
    { targetSubjectId: s.id, targetSlug: 'b', context: '[[B]]' },
    { targetSubjectId: s.id, targetSlug: 'ghost', context: '[[ghost]]' },
  ]);
  // 跨主题入链：s2 的页 x → s:c（c 因此不是 orphan）
  pagesRepo.setLinksForPage(s2.id, 'x', [
    { targetSubjectId: s.id, targetSlug: 'c', context: '[[s-lint:c]]' },
  ]);

  const { runDeterministicChecksForSubject } = await import('../lint-deterministic');
  return { run: () => runDeterministicChecksForSubject(s) };
}

describe('runDeterministicChecksForSubject', () => {
  it('broken-link：本主题指向不存在页报，指向存在页不报', async () => {
    const { run } = await setup();
    const broken = run().filter((f) => f.type === 'broken-link');
    expect(broken.map((f) => f.pageSlug)).toContain('a');
    expect(broken.some((f) => f.description.includes('ghost'))).toBe(true);
    expect(broken.some((f) => f.description.includes('[[b]]'))).toBe(false);
  });

  it('orphan：无入链页报；有本主题或跨主题入链的页不报', async () => {
    const { run } = await setup();
    const orphans = run()
      .filter((f) => f.type === 'orphan')
      .map((f) => f.pageSlug);
    expect(orphans).toContain('a'); // 无入链
    expect(orphans).not.toContain('b'); // 本主题入链 a→b
    expect(orphans).not.toContain('c'); // 跨主题入链 s2:x→c → 证明 orphan 用的是跨主题 allLinks
  });

  it('orphan：主题只有一篇内容页（含 meta 页）时不报——没有别的页能链到它', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const pagesRepo = await import('@/server/db/repos/pages-repo');
    const solo = subjectsRepo.create({ slug: 'solo-lint', name: 'Solo' });
    pagesRepo.upsertPage({ ...page(solo.id, 'index'), tags: ['meta'] });
    pagesRepo.upsertPage({ ...page(solo.id, 'notes'), tags: ['meta'] });
    pagesRepo.upsertPage(page(solo.id, 'only-article'));
    // index 链到它也不算入链（meta 出链被排除），此前会被误报为 orphan
    pagesRepo.setLinksForPage(solo.id, 'index', [
      { targetSubjectId: solo.id, targetSlug: 'only-article', context: '[[only-article]]' },
    ]);
    const { runDeterministicChecksForSubject } = await import('../lint-deterministic');
    expect(runDeterministicChecksForSubject(solo).filter((f) => f.type === 'orphan')).toEqual([]);
  });

  it('orphan：主题有两篇互不相链的内容页时仍都报', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const pagesRepo = await import('@/server/db/repos/pages-repo');
    const duo = subjectsRepo.create({ slug: 'duo-lint', name: 'Duo' });
    pagesRepo.upsertPage({ ...page(duo.id, 'index'), tags: ['meta'] });
    pagesRepo.upsertPage(page(duo.id, 'p1'));
    pagesRepo.upsertPage(page(duo.id, 'p2'));
    const { runDeterministicChecksForSubject } = await import('../lint-deterministic');
    const orphans = runDeterministicChecksForSubject(duo)
      .filter((f) => f.type === 'orphan')
      .map((f) => f.pageSlug)
      .sort();
    expect(orphans).toEqual(['p1', 'p2']);
  });
});

describe('pageHasInboundLinks', () => {
  async function setupInbound() {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const pagesRepo = await import('@/server/db/repos/pages-repo');
    const s = subjectsRepo.create({ slug: 's-inb', name: 'S' });
    const s2 = subjectsRepo.create({ slug: 's2-inb', name: 'S2' });

    // 真实 vault 的 index/log 带 `meta` tag —— `isMetaPage` 按 tag 判定而非 slug
    pagesRepo.upsertPage({ ...page(s.id, 'index'), tags: ['meta'] });
    pagesRepo.upsertPage(page(s.id, 'only-index-links-me'));
    pagesRepo.upsertPage(page(s.id, 'content-links-me'));
    pagesRepo.upsertPage(page(s.id, 'cross-links-me'));
    pagesRepo.upsertPage(page(s.id, 'nobody-links-me'));
    pagesRepo.upsertPage(page(s.id, 'linker'));
    pagesRepo.upsertPage({ ...page(s.id, 'meta-tagged'), tags: ['meta'] });
    pagesRepo.upsertPage(page(s.id, 'meta-tagged-links-me'));
    pagesRepo.upsertPage(page(s2.id, 'x'));

    // index 是 meta 页：它的出链不该算入链
    pagesRepo.setLinksForPage(s.id, 'index', [
      { targetSubjectId: s.id, targetSlug: 'only-index-links-me', context: '[[a]]' },
    ]);
    pagesRepo.setLinksForPage(s.id, 'linker', [
      { targetSubjectId: s.id, targetSlug: 'content-links-me', context: '[[b]]' },
    ]);
    pagesRepo.setLinksForPage(s2.id, 'x', [
      { targetSubjectId: s.id, targetSlug: 'cross-links-me', context: '[[s-inb:c]]' },
    ]);
    pagesRepo.setLinksForPage(s.id, 'meta-tagged', [
      { targetSubjectId: s.id, targetSlug: 'meta-tagged-links-me', context: '[[d]]' },
    ]);

    const mod = await import('../lint-deterministic');
    return { subject: s, ...mod };
  }

  it('内容页入链算，meta 页（index）出链不算', async () => {
    const { subject, pageHasInboundLinks } = await setupInbound();
    expect(pageHasInboundLinks(subject, 'content-links-me')).toBe(true);
    expect(pageHasInboundLinks(subject, 'only-index-links-me')).toBe(false);
  });

  it('跨主题入链算', async () => {
    const { subject, pageHasInboundLinks } = await setupInbound();
    expect(pageHasInboundLinks(subject, 'cross-links-me')).toBe(true);
  });

  it('完全无入链为 false', async () => {
    const { subject, pageHasInboundLinks } = await setupInbound();
    expect(pageHasInboundLinks(subject, 'nobody-links-me')).toBe(false);
  });

  it('与 checkOrphanPages 口径一致：报为 orphan ⟺ 无入链', async () => {
    const { subject, pageHasInboundLinks, runDeterministicChecksForSubject } =
      await setupInbound();
    const orphanSlugs = new Set(
      runDeterministicChecksForSubject(subject)
        .filter((f) => f.type === 'orphan')
        .map((f) => f.pageSlug),
    );
    const pagesRepo = await import('@/server/db/repos/pages-repo');

    for (const p of pagesRepo.getAllPages(subject.id)) {
      // orphan 检查本身会跳过 meta slug 与 meta tag 页，这些页不参与一致性断言
      if (p.slug === 'index' || (p.tags ?? []).includes('meta')) continue;
      expect(orphanSlugs.has(p.slug)).toBe(!pageHasInboundLinks(subject, p.slug));
    }
  });
});

describe('checkStaleSourcesForPage', () => {
  it('stale-source finding 带精确的 sourceId 和 sourceFilename', async () => {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const pagesRepo = await import('@/server/db/repos/pages-repo');
    const sourcesRepo = await import('@/server/db/repos/sources-repo');
    const subject = subjectsRepo.create({ slug: 's-stale', name: 'S' });
    const wikiPage = page(subject.id, 'stale-page');
    const source = {
      id: 'src-stale',
      subjectId: subject.id,
      filename: 'stale-source.md',
      contentHash: 'original-hash',
      parsedAt: NOW,
      metadataJson: '{}',
    };
    pagesRepo.upsertPage(wikiPage);
    sourcesRepo.upsertSource(source);
    sourcesRepo.linkPageSource(subject.id, wikiPage.slug, source.id);

    const { checkStaleSourcesForPage } = await import(
      '@/server/services/lint-deterministic'
    );
    const finding = checkStaleSourcesForPage(subject, wikiPage)[0];

    expect(finding).toMatchObject({
      type: 'stale-source',
      sourceId: source.id,
      sourceFilename: source.filename,
    });
  });
});

describe('checkOrphanSources', () => {
  async function setupOrphans() {
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const jobsRepo = await import('@/server/db/repos/jobs-repo');
    const { getRawDb } = await import('@/server/db/client');
    const db = getRawDb();
    const s = subjectsRepo.create({ slug: 's-orph', name: 'S' });

    const insSrc = db.prepare(
      `INSERT INTO sources (id, subject_id, filename, content_hash, parsed_at, metadata_json)
       VALUES (?,?,?,?,?,?)`
    );
    // 五个 source，全部零 page_sources 关联，job 状态各不同
    insSrc.run('src-failed', s.id, 'failed.md', 'h1', null, '{}');
    insSrc.run('src-running', s.id, 'running.md', 'h2', null, '{}');
    insSrc.run('src-pending', s.id, 'pending.md', 'h3', null, '{}');
    insSrc.run('src-nojob', s.id, 'nojob.md', 'h4', null, '{}');
    insSrc.run('src-done', s.id, 'done.md', 'h5', null, '{}');
    // 第六个 source 已被页面引用 → 不进候选
    insSrc.run('src-linked', s.id, 'linked.md', 'h6', null, '{}');
    db.prepare(`INSERT INTO page_sources (subject_id, page_slug, source_id) VALUES (?,?,?)`)
      .run(s.id, 'some-page', 'src-linked');

    const mkJob = (sourceId: string, filename: string, status: string) => {
      const j = jobsRepo.enqueueJob('ingest', { sourceId, filename, subjectId: s.id }, s.id);
      db.prepare(`UPDATE jobs SET status = ? WHERE id = ?`).run(status, j.id);
      return j;
    };
    const failedJob = mkJob('src-failed', 'failed.md', 'failed');
    mkJob('src-running', 'running.md', 'running');
    mkJob('src-pending', 'pending.md', 'pending');
    mkJob('src-done', 'done.md', 'completed');

    const { checkOrphanSources } = await import('@/server/services/lint-deterministic');
    return { s, failedJob, checkOrphanSources };
  }

  it('failed job → 报 finding 且带 failedJobId', async () => {
    const { s, failedJob, checkOrphanSources } = await setupOrphans();
    const findings = checkOrphanSources(s);
    const f = findings.find((x) => x.sourceId === 'src-failed');
    expect(f).toBeDefined();
    expect(f!.type).toBe('orphan-source');
    expect(f!.severity).toBe('warning');
    expect(f!.pageSlug).toBe('');
    expect(f!.sourceFilename).toBe('failed.md');
    expect(f!.failedJobId).toBe(failedJob.id);
  });

  it('pending / running job → 跳过（在途，正常）', async () => {
    const { s, checkOrphanSources } = await setupOrphans();
    const findings = checkOrphanSources(s);
    expect(findings.find((x) => x.sourceId === 'src-running')).toBeUndefined();
    expect(findings.find((x) => x.sourceId === 'src-pending')).toBeUndefined();
  });

  it('查无 job → 报 finding 且 failedJobId 为 null', async () => {
    const { s, checkOrphanSources } = await setupOrphans();
    const f = checkOrphanSources(s).find((x) => x.sourceId === 'src-nojob');
    expect(f).toBeDefined();
    expect(f!.failedJobId).toBeNull();
  });

  it('completed 但零关联 → 报 finding（溯源丢失）且 failedJobId 为 null', async () => {
    const { s, checkOrphanSources } = await setupOrphans();
    const f = checkOrphanSources(s).find((x) => x.sourceId === 'src-done');
    expect(f).toBeDefined();
    expect(f!.failedJobId).toBeNull();
    expect(f!.description).toContain('completed');
  });

  it('已被页面引用的 source 不报', async () => {
    const { s, checkOrphanSources } = await setupOrphans();
    expect(checkOrphanSources(s).find((x) => x.sourceId === 'src-linked')).toBeUndefined();
  });

  it('并入 runDeterministicChecksForSubject 输出', async () => {
    const { s } = await setupOrphans();
    const { runDeterministicChecksForSubject } = await import('@/server/services/lint-deterministic');
    const all = runDeterministicChecksForSubject(s);
    expect(all.filter((x) => x.type === 'orphan-source').length).toBe(3); // failed + nojob + done
  });
});

describe('checkThinPages', () => {
  const FM = (sources: string[]) => [
    '---',
    'title: T',
    "created: '2026-01-01T00:00:00.000Z'",
    "updated: '2026-01-01T00:00:00.000Z'",
    'tags: []',
    sources.length ? `sources:\n${sources.map((s) => `  - ${s}`).join('\n')}` : 'sources: []',
    '---',
    '',
  ].join('\n');

  async function setupThin() {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const s = subjectsRepo.create({ slug: 's-thin', name: 'S' });
    const wikiDir = join(process.env.VAULT_PATH!, 'wiki', 's-thin');
    mkdirSync(wikiDir, { recursive: true });
    const write = (slug: string, fm: string, body: string) =>
      writeFileSync(join(wikiDir, `${slug}.md`), `${fm}${body}\n`);

    write('stub', FM([]), '# 短 stub\n\n一小段占位内容。');
    write('short-but-sourced', FM(['a.md']), '# 短但有来源\n\n一小段内容。');
    write('long-enough', FM([]), `# 长页\n\n${'内容充实。'.repeat(200)}`);
    write('index', FM([]), '# 目录\n\n- 短。');

    const { checkThinPages, runDeterministicChecksForSubject } = await import(
      '@/server/services/lint-deterministic'
    );
    return { s, checkThinPages, runDeterministicChecksForSubject };
  }

  it('正文过短且零来源 → 报 thin-page（info）', async () => {
    const { s, checkThinPages } = await setupThin();
    const f = checkThinPages(s).find((x) => x.pageSlug === 'stub');
    expect(f).toBeDefined();
    expect(f!.type).toBe('thin-page');
    expect(f!.severity).toBe('info');
  });

  it('短但有来源的页不报；正文足长的页不报；meta 页（index）跳过', async () => {
    const { s, checkThinPages } = await setupThin();
    const slugs = checkThinPages(s).map((f) => f.pageSlug);
    expect(slugs).not.toContain('short-but-sourced');
    expect(slugs).not.toContain('long-enough');
    expect(slugs).not.toContain('index');
  });

  it('并入 runDeterministicChecksForSubject 输出', async () => {
    const { s, runDeterministicChecksForSubject } = await setupThin();
    const all = runDeterministicChecksForSubject(s);
    expect(all.some((f) => f.type === 'thin-page' && f.pageSlug === 'stub')).toBe(true);
  });
});

/**
 * malformed-math：页面含渲染管线无法正确解析的数学定界符（`\(…\)` / `\[…\]`，或跨行 `$$`
 * 围栏与内容同行）。判据直接复用归一函数的干跑计数——另写探测器必与归一规则漂移。
 * 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md`。
 */
describe('checkMalformedMath', () => {
  const FM = [
    '---',
    'title: T',
    "created: '2026-01-01T00:00:00.000Z'",
    "updated: '2026-01-01T00:00:00.000Z'",
    'tags: []',
    'sources: []',
    '---',
    '',
  ].join('\n');

  async function setupMath() {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const subjectsRepo = await import('@/server/db/repos/subjects-repo');
    const s = subjectsRepo.create({ slug: 's-math', name: 'S' });
    const wikiDir = join(process.env.VAULT_PATH!, 'wiki', 's-math');
    mkdirSync(wikiDir, { recursive: true });
    const write = (slug: string, body: string) =>
      writeFileSync(join(wikiDir, `${slug}.md`), `${FM}${body}\n`);

    write('bad-close', '- $$\n  a=42\n$$\n后文');
    write('excess-indent', '$$\na=42\n    $$\n后文');
    write('valid-close', '- $$\n  a=42\n     $$\n后文');
    write('lost-value', '$$-1.5\\%\r$$\r\n\r\n后文');
    write('crlf-clean', '$$\r\n-1.5\\%\r\n$$\r\n\r\n后文');
    write('reflow', '验算\n\n$$\\begin{aligned}\na&=1\n\\end{aligned}$$\n\n后文');
    write('reflow-two', '$$x\ny$$\n\n$$\\begin{aligned}\na&=1\n\\end{aligned}$$');
    write('latex-native', '一个 \\(m\\times n\\) 矩阵');
    write('mixed-prefix', '  $$\\begin{aligned}\na&=1\n  \\end{aligned}$$');
    write('clean', '正常 $x$ 与\n\n$$\n\\begin{aligned}\na&=1\n\\end{aligned}\n$$\n\n单行 $$y$$ 也合法');

    const { checkMalformedMath, runDeterministicChecksForSubject } = await import(
      '@/server/services/lint-deterministic'
    );
    return { s, checkMalformedMath, runDeterministicChecksForSubject };
  }

  it('形态 A 页 → 一条 warning，evidence 带 reflowed 计数', async () => {
    const { s, checkMalformedMath } = await setupMath();
    const f = checkMalformedMath(s).find((x) => x.pageSlug === 'reflow');
    expect(f).toBeDefined();
    expect(f!.type).toBe('malformed-math');
    expect(f!.severity).toBe('warning');
    expect(f!.evidence?.[0]?.quote).toContain('reflowed 1');
  });

  it('同页多处坏块仍只报一条，且 description 不随计数变化（finding ID 稳定）', async () => {
    const { s, checkMalformedMath } = await setupMath();
    const all = checkMalformedMath(s);
    const one = all.find((x) => x.pageSlug === 'reflow')!;
    const two = all.filter((x) => x.pageSlug === 'reflow-two');
    expect(two).toHaveLength(1);
    // 除 slug 外逐字相同：计数只进 evidence，不进 description
    expect(two[0].description).toBe(one.description.replace('"reflow"', '"reflow-two"'));
    expect(two[0].description).not.toMatch(/reflowed|replaced|skipped|\d/);
    expect(two[0].evidence?.[0]?.quote).toContain('reflowed 2');
  });

  it('LaTeX 原生定界符页也报（replaced 计数）', async () => {
    const { s, checkMalformedMath } = await setupMath();
    const f = checkMalformedMath(s).find((x) => x.pageSlug === 'latex-native');
    expect(f).toBeDefined();
    expect(f!.evidence?.[0]?.quote).toContain('replaced 1');
  });

  it('混合前缀（归一会拒绝）→ 报且 suggestedFix 指明需人工处理', async () => {
    const { s, checkMalformedMath } = await setupMath();
    const f = checkMalformedMath(s).find((x) => x.pageSlug === 'mixed-prefix');
    expect(f).toBeDefined();
    expect(f!.evidence?.[0]?.quote).toContain('skipped 1');
    expect(f!.suggestedFix).toMatch(/人工|manual/i);
  });

  it('合规页零 finding', async () => {
    const { s, checkMalformedMath } = await setupMath();
    expect(checkMalformedMath(s).map((f) => f.pageSlug)).not.toContain('clean');
  });

  it('并入 runDeterministicChecksForSubject 输出', async () => {
    const { s, runDeterministicChecksForSubject } = await setupMath();
    const all = runDeterministicChecksForSubject(s);
    expect(all.some((f) => f.type === 'malformed-math' && f.pageSlug === 'reflow')).toBe(true);
  });

  it('识别历史 CR 围栏同排数值，跳过合规 CRLF', async () => {
    const { s, checkMalformedMath } = await setupMath();
    const findings = checkMalformedMath(s);
    expect(findings.find(f => f.pageSlug === 'lost-value')?.evidence?.[0]?.quote).toContain('reflowed 1');
    expect(findings.some(f => f.pageSlug === 'crlf-clean')).toBe(false);
  });

  it('闭栏脱离原容器或缩进成公式内容时保留原文并提示人工处理', async () => {
    const { s, checkMalformedMath } = await setupMath();
    const all = checkMalformedMath(s);
    for (const id of ['bad-close', 'excess-indent']) {
      const problem = all.find(f => f.pageSlug === id);
      expect(problem?.evidence?.[0].quote).toContain('skipped 1');
      expect(problem?.suggestedFix).toMatch(/人工|manual/i);
    }
    expect(all.some(f => f.pageSlug === 'valid-close')).toBe(false);
  });
});
