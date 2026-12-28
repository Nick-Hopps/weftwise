/**
 * Saga 漏斗的数学定界符归一（`docs/specs/2026-09-15-math-delimiter-write-side-normalization.md`）。
 *
 * 目标不变量：vault 里的 wiki markdown 正文不含渲染管线认不出的数学定界符。
 * 阅读页正文走 `selectionBlocks: true`，渲染端刻意不归一（原 spec 的 C1），
 * 所以这道保证只能由落库侧提供——`createChangeset` 是 13 个写入调用点的唯一漏斗。
 *
 * Mock 策略同 `wiki-transaction.test.ts`：只有 `createChangeset` 这个纯构造函数被测，
 * 但模块顶层 import 了 git / store / db，故一并替换成空壳。
 */
import { describe, expect, it, vi } from 'vitest';
import type { ChangesetEntry } from '@/lib/contracts';

vi.mock('../../git/git-service', () => ({
  getVaultHead: vi.fn(),
  commitVaultChanges: vi.fn(),
  restoreToHead: vi.fn(),
  cleanUntrackedPaths: vi.fn(),
}));
vi.mock('../wiki-store', () => ({ writeVaultFiles: vi.fn(), deleteVaultFile: vi.fn() }));
vi.mock('../indexer', () => ({ indexTouchedPages: vi.fn(), rebuildPageIndex: vi.fn() }));
vi.mock('../page-identity-migration', () => ({
  collectPageIdentityMoves: vi.fn(() => []),
  migratePageIdentityCaches: vi.fn(),
}));
vi.mock('../../db/client', () => ({ getRawDb: vi.fn() }));
vi.mock('../../db/repos/pages-repo', () => ({
  getAllPages: vi.fn(() => []),
  getTitleToSlugMap: vi.fn(() => new Map()),
  getPageBySlug: vi.fn(() => null),
}));
vi.mock('../../db/repos/subjects-repo', () => ({ getById: vi.fn(), getBySlug: vi.fn() }));
vi.mock('../vault-mutex', () => ({ acquireVaultWriteLock: vi.fn() }));

import { createChangeset } from '../wiki-transaction';

const SUBJECT = { id: 's1', slug: 'linear-algebra' };
const build = (entries: ChangesetEntry[]) => createChangeset('job-1', SUBJECT, entries).entries;

describe('createChangeset —— 数学定界符归一', () => {
  it('把页面正文里的 \\(…\\) / \\[…\\] 归一成 $…$ / $$…$$', () => {
    // 复刻 vault 里 matrix.md 的真实形态：行内 \( \) 与独占成行的 \[ \]。
    const content = [
      '---',
      'title: 矩阵',
      '---',
      '',
      '一个 \\(m\\times n\\) 实矩阵写作',
      '',
      '\\[',
      'A=(a_{ij})',
      '\\]',
      '',
      '其中 \\(i\\) 是行下标。',
    ].join('\n');

    const [entry] = build([
      { action: 'create', path: 'wiki/linear-algebra/matrix.md', content },
    ]);

    expect(entry.content).toContain('一个 $m\\times n$ 实矩阵');
    expect(entry.content).toContain('$$\nA=(a_{ij})\n$$');
    expect(entry.content).toContain('其中 $i$ 是行下标。');
    expect(entry.content).not.toMatch(/\\[[(]/);
  });

  it('列表项内缩进的独占行公式：归一后缩进保留，容器块不被撕开', () => {
    // 归一产物会落进 vault 并 commit——顶格输出是**持久化内容损坏**（公式退回字面文本、
    // 后续正文被未闭合的 math 节点吞掉），事后修渲染端也救不回来。
    const content = '1. 第一步\n\n   \\[ E=mc^2 \\]\n\n   第一步结束。\n';
    const [entry] = build([
      { action: 'update', path: 'wiki/linear-algebra/matrix.md', content },
    ]);
    expect(entry.content).toBe('1. 第一步\n\n   $$\n   E=mc^2\n   $$\n\n   第一步结束。\n');
  });

  it.each(['create', 'update'] as const)('%s 保留已闭合的 CRLF 公式围栏及随后的正文', action => {
    const content = '说明。\r\n\r\n$$\r\n- 25\\%\r\n$$\r\n\r\n下一段。';
    const [entry] = build([{ action, path: 'wiki/linear-algebra/matrix.md', content }]);
    expect(entry.content).toBe(content);
  });

  it('update 语义同样归一', () => {
    const [entry] = build([
      { action: 'update', path: 'wiki/linear-algebra/matrix.md', content: '秩 \\(r\\) 满足' },
    ]);
    expect(entry.content).toBe('秩 $r$ 满足');
  });

  it('公式体内的 \\( 不动 —— KaTeX 认 \\text{第 \\(m\\) 行}，改了反而坏', () => {
    const content = '$$\n\\text{第 \\(m\\) 行}\n$$';
    const [entry] = build([
      { action: 'update', path: 'wiki/linear-algebra/matrix.md', content },
    ]);
    expect(entry.content).toBe(content);
  });

  it('delete entry 不被触碰（content 为 null）', () => {
    const [entry] = build([
      { action: 'delete', path: 'wiki/linear-algebra/matrix.md', content: null },
    ]);
    expect(entry.content).toBeNull();
  });

  it('auxiliary source sidecar（JSON）逐字节不动', () => {
    // sidecar 是 JSON，`\\(` 在其中是合法转义序列的一部分，归一会破坏 JSON.parse。
    const json = JSON.stringify({ excerpt: '一个 \\(m\\times n\\) 矩阵' });
    const [entry] = build([
      {
        action: 'update',
        path: '.llm-wiki/sources/linear-algebra/src-1.json',
        content: json,
        auxiliary: true,
        auxiliaryKind: 'source-sidecar',
      },
    ]);
    expect(entry.content).toBe(json);
  });

  it('base64 资产逐字节不动', () => {
    const b64 = Buffer.from('\\(not math\\)').toString('base64');
    const [entry] = build([
      {
        action: 'create',
        path: 'assets/linear-algebra/fig.png',
        content: b64,
        contentEncoding: 'base64',
        auxiliary: true,
        auxiliaryKind: 'asset',
        assetFor: 'matrix',
      },
    ]);
    expect(entry.content).toBe(b64);
  });

  it('无定界符时返回同一个 entry 对象（不做无谓拷贝）', () => {
    const entries: ChangesetEntry[] = [
      { action: 'update', path: 'wiki/linear-algebra/matrix.md', content: '秩 $r$ 满足' },
    ];
    expect(build(entries)[0]).toBe(entries[0]);
  });

  it('不改写调用方传入的原数组与原对象', () => {
    const entries: ChangesetEntry[] = [
      { action: 'update', path: 'wiki/linear-algebra/matrix.md', content: '秩 \\(r\\) 满足' },
    ];
    build(entries);
    expect(entries[0].content).toBe('秩 \\(r\\) 满足');
  });

  it('跨行 $$ 围栏与内容同行（形态 A）→ 落盘为首尾独占行的围栏', () => {
    // 2026-09-16 真实事故：`$$\begin{aligned}` 让 remark-math 把环境声明当 meta 丢弃、
    // `\end{aligned}$$` 不独占行让块开到文末，后半篇正文被吞进一个 katex-error。
    const content = '验算：\n\n$$\\begin{aligned}\n(1,1):&=1\\\\\n(1,2):&=0\n\\end{aligned}$$\n\n后文。';
    const [entry] = build([
      { action: 'update', path: 'wiki/linear-algebra/cramers.md', content },
    ]);
    expect(entry.content).toBe('验算：\n\n$$\n\\begin{aligned}\n(1,1):&=1\\\\\n(1,2):&=0\n\\end{aligned}\n$$\n\n后文。');
  });

  it('日志按类型分计：重铺围栏打 reflowed，换定界符打 replaced，互不混淆', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      build([
        { action: 'update', path: 'wiki/linear-algebra/a.md', content: '$$x\ny$$' },
      ]);
      const reflowLogs = warn.mock.calls.map((c) => String(c[0]));
      expect(reflowLogs.some((m) => /reflowed 1/.test(m) && /a\.md/.test(m))).toBe(true);
      expect(reflowLogs.some((m) => /replaced/.test(m))).toBe(false);

      warn.mockClear();
      build([
        { action: 'update', path: 'wiki/linear-algebra/b.md', content: '秩 \\(r\\)' },
      ]);
      const replaceLogs = warn.mock.calls.map((c) => String(c[0]));
      expect(replaceLogs.some((m) => /replaced 1/.test(m) && /b\.md/.test(m))).toBe(true);
      expect(replaceLogs.some((m) => /reflowed/.test(m))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('movedFromPath 等 entry 元数据在归一后保留', () => {
    const [entry] = build([
      {
        action: 'create',
        path: 'wiki/linear-algebra/matrix.md',
        content: '秩 \\(r\\)',
        movedFromPath: 'wiki/linear-algebra/old-matrix.md',
      },
    ]);
    expect(entry.movedFromPath).toBe('wiki/linear-algebra/old-matrix.md');
    expect(entry.content).toBe('秩 $r$');
  });

  it('原生 CRLF 块独立落盘，数值不会成为公式属性', () => {
    const [entry] = build([{
      action: 'update', path: 'wiki/linear-algebra/delta.md',
      content: '开头\r\n\r\n\\[\r\n-1.5\\%\r\n\\]\r\n\r\n结论',
    }]);
    expect(entry.content).toBe('开头\r\n\r\n$$\r\n-1.5\\%\r\n$$\r\n\r\n结论');
  });
});

it.each(['--- yaml', '--- yml', '---yaml', '---YML'])('写入保留合法 %s 页头中的公式原文', async heading => {
  const { parseFrontmatter, validateFrontmatter } = await import('../frontmatter');
  const header = [
    heading, "title: '示例 \\(old\\)'", "summary: '标记 \\[abc\\]'", 'created: 2026-12-28', 'updated: 2026-12-28',
    'tags: []', 'sources: []', '---', '',
  ].join('\n');
  const content = header + '正文 \\(new\\)';
  const { data } = parseFrontmatter(content);
  expect(validateFrontmatter({ ...data })).toEqual({ valid: true, errors: [] });
  const [entry] = build([{ action: 'create', path: 'wiki/linear-algebra/matrix.md', content }]);
  expect(entry.content).toBe(header + '正文 $new$');
});

it('写入只重铺列表起始公式，保留注释内的美元符和后文', () => {
  const clean = '$$\rz=42 % $$\r-15\r$$\r\r';
  const content = clean + '- $$-1.5\\%\r  $$\r\r后文';
  const [entry] = build([{ action: 'create', path: 'wiki/linear-algebra/matrix.md', content }]);
  expect(entry.content).toBe(clean + '- $$\r  -1.5\\%\r  $$\r\r后文');
});
