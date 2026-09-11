import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  EnrichedLintFinding,
  PostconditionScope,
  Subject,
} from '@/lib/contracts';

const generateMock = vi.hoisted(() => vi.fn());
vi.mock('@/server/llm/provider-registry', () => ({
  generateStructuredOutput: generateMock,
}));

const wikiFiles = vi.hoisted(() => ({
  current: [] as Array<{ slug: string; content: string }>,
}));
const wikiMock = vi.hoisted(() => ({
  scanWikiPages: vi.fn(() => wikiFiles.current.map((file) => ({
    subjectSlug: 'general',
    slug: file.slug,
    relativePath: `wiki/general/${file.slug}.md`,
    path: `/vault/wiki/general/${file.slug}.md`,
    content: file.content,
  }))),
}));
vi.mock('@/server/wiki/wiki-store', () => wikiMock);

vi.mock('@/server/db/repos/pages-repo', () => ({
  getAllPages: vi.fn(() => [
    { subjectId: 's1', slug: 'a', title: 'A' },
    { subjectId: 's1', slug: 'b', title: 'B 的标题' },
  ]),
}));
vi.mock('@/server/db/repos/settings-repo', () => ({
  getWikiLanguage: vi.fn(() => 'Chinese'),
}));

import {
  MAX_SEMANTIC_PROMPT_CHARS,
  MAX_SEMANTIC_RECHECK_FINDINGS,
  recheckFixSemanticPostconditions,
  semanticFindingId,
} from '../fix-semantic-postcondition';

const subject: Subject = {
  id: 's1',
  slug: 'general',
  name: 'General',
  description: '',
  augmentationLevel: 'standard',
  createdAt: '2026-07-12T00:00:00.000Z',
  updatedAt: '2026-07-12T00:00:00.000Z',
};

const scope: PostconditionScope = {
  jobId: 'job-1',
  subjectId: 's1',
  createdSlugs: [],
  updatedSlugs: ['a'],
  deletedSlugs: [],
  touchedSlugs: ['a'],
  operationIds: ['op-1'],
};
const emptyScope: PostconditionScope = { ...scope, touchedSlugs: [], updatedSlugs: [], operationIds: [] };

let nextId = 0;
function finding(
  type: EnrichedLintFinding['type'],
  pageSlug: string,
  description: string,
  extra: Partial<EnrichedLintFinding> = {},
): EnrichedLintFinding {
  nextId += 1;
  return {
    id: String(nextId).padStart(64, '0'),
    type,
    severity: 'warning',
    pageSlug,
    description,
    suggestedFix: null,
    subjectId: 's1',
    subjectSlug: 'general',
    ...extra,
  };
}

function contradictionFinding() {
  return finding('contradiction', 'a', 'A 与 b 中的说法冲突');
}

function crossrefFinding(targetSlug: string | undefined = 'b') {
  return finding('missing-crossref', 'a', 'a 提到 b 但没有 wikilink', { targetSlug });
}

/** 默认：a 页没有指向 b 的链接（即 crossref 仍未修好）。 */
function setPages(files: Array<{ slug: string; content: string }>) {
  wikiFiles.current = files;
}

describe('recheckFixSemanticPostconditions', () => {
  beforeEach(() => {
    generateMock.mockReset();
    wikiMock.scanWikiPages.mockClear();
    setPages([
      { slug: 'a', content: '# A\nCurrent A content 提到 b 但没有链接。' },
      { slug: 'b', content: '# B\nCurrent B content.' },
    ]);
  });

  describe('missing-crossref：确定性判据，不进模型', () => {
    it('页面已有链接 → resolved，且一次模型都不调用', async () => {
      setPages([
        { slug: 'a', content: '# A\n见 [[b]] 一节。' },
        { slug: 'b', content: '# B' },
      ]);
      const item = crossrefFinding();

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [item],
        shouldCancel: () => false,
      });

      expect(generateMock).not.toHaveBeenCalled();
      expect(result).toEqual({
        status: 'clean',
        residualFindings: [],
        resolvedFindingIds: [item.id],
        error: null,
      });
    });

    it('页面仍无链接 → residual，且一次模型都不调用', async () => {
      const item = crossrefFinding();

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [item],
        shouldCancel: () => false,
      });

      expect(generateMock).not.toHaveBeenCalled();
      expect(result.status).toBe('residual');
      expect(result.resolvedFindingIds).toEqual([]);
      expect(result.residualFindings).toEqual([
        expect.objectContaining({ type: 'missing-crossref', pageSlug: 'a' }),
      ]);
    });

    // D4：判据独立于本轮写入范围。链接是上一轮 Fix 或人工补的同样算已解决，
    // 否则「零写入 → 未触达 → skipped」会让该 finding 永远留在 Health 列表。
    it('本轮零写入（operationIds 为空）时仍然判定，已有链接照样 resolved', async () => {
      setPages([
        { slug: 'a', content: '# A\n见 [[b]] 一节。' },
        { slug: 'b', content: '# B' },
      ]);
      const item = crossrefFinding();

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope: emptyScope,
        findings: [item],
        shouldCancel: () => false,
      });

      expect(generateMock).not.toHaveBeenCalled();
      expect(result.status).toBe('clean');
      expect(result.resolvedFindingIds).toEqual([item.id]);
    });

    it('本轮零写入且链接仍缺失 → residual', async () => {
      const item = crossrefFinding();

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope: emptyScope,
        findings: [item],
        shouldCancel: () => false,
      });

      expect(result.status).toBe('residual');
      expect(result.residualFindings).toHaveLength(1);
    });

    it('标题形式的链接经页面标题解析后算已解决', async () => {
      setPages([
        { slug: 'a', content: '# A\n见 [[B 的标题]]。' },
        { slug: 'b', content: '# B' },
      ]);
      const item = crossrefFinding();

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [item],
        shouldCancel: () => false,
      });

      expect(result.resolvedFindingIds).toEqual([item.id]);
    });
  });

  describe('contradiction：保留单次无工具 LLM 复检', () => {
    it('映射 resolved / residual，只调用一次', async () => {
      const resolved = contradictionFinding();
      const residual = finding('contradiction', 'b', 'b 与 a 中的说法冲突');
      generateMock.mockResolvedValue({
        decisions: [
          { findingId: semanticFindingId(resolved), status: 'resolved', reason: '两页现已一致' },
          { findingId: semanticFindingId(residual), status: 'residual', reason: '仍然冲突' },
        ],
      });

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [resolved, residual],
        shouldCancel: () => false,
      });

      expect(generateMock).toHaveBeenCalledTimes(1);
      expect(generateMock.mock.calls[0][0]).toBe('lint');
      expect(result.status).toBe('residual');
      expect(result.residualFindings).toEqual([
        expect.objectContaining({
          type: 'contradiction',
          pageSlug: 'b',
          description: expect.stringContaining('仍然冲突'),
        }),
      ]);
      expect(result.resolvedFindingIds).toEqual([resolved.id]);
    });

    it('送进模型的 finding 里没有 missing-crossref', async () => {
      const contradiction = contradictionFinding();
      const crossref = crossrefFinding();
      generateMock.mockResolvedValue({
        decisions: [
          { findingId: semanticFindingId(contradiction), status: 'resolved', reason: 'ok' },
        ],
      });

      await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [contradiction, crossref],
        shouldCancel: () => false,
      });

      const payload = JSON.parse(String(generateMock.mock.calls[0][3]));
      expect(payload.findings).toHaveLength(1);
      expect(payload.findings[0].type).toBe('contradiction');
    });

    // D7：零写入时 contradiction 没有确定性判据可用，不为此付一次模型调用；
    // 它会在 fix-service 侧落到 skipped。
    it('本轮零写入时不跑模型', async () => {
      const result = await recheckFixSemanticPostconditions({
        subject,
        scope: emptyScope,
        findings: [contradictionFinding()],
        shouldCancel: () => false,
      });

      expect(generateMock).not.toHaveBeenCalled();
      expect(result).toEqual({
        status: 'clean',
        residualFindings: [],
        resolvedFindingIds: [],
        error: null,
      });
    });

    it('缺失、重复与未知 decision 都保守保留原 finding', async () => {
      const first = contradictionFinding();
      const second = finding('contradiction', 'b', '另一处冲突');
      generateMock.mockResolvedValue({
        decisions: [
          { findingId: semanticFindingId(first), status: 'resolved', reason: 'resolved once' },
          { findingId: semanticFindingId(first), status: 'resolved', reason: 'duplicate' },
          { findingId: 'f'.repeat(64), status: 'resolved', reason: 'unknown' },
        ],
      });

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [first, second],
        shouldCancel: () => false,
      });

      expect(result.status).toBe('residual');
      expect(result.residualFindings).toHaveLength(2);
      expect(result.resolvedFindingIds).toEqual([]);
    });

    it('超过单次 finding 上限的条目不进入模型且保守 residual', async () => {
      const findings = Array.from(
        { length: MAX_SEMANTIC_RECHECK_FINDINGS + 1 },
        (_, index) => finding('contradiction', 'a', `conflict ${index}`),
      );
      generateMock.mockResolvedValue({
        decisions: findings.slice(0, MAX_SEMANTIC_RECHECK_FINDINGS).map((item) => ({
          findingId: semanticFindingId(item),
          status: 'resolved',
          reason: 'resolved',
        })),
      });

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings,
        shouldCancel: () => false,
      });

      expect(result.status).toBe('residual');
      expect(result.residualFindings).toEqual([
        expect.objectContaining({ description: expect.stringContaining('conflict 40') }),
      ]);
    });

    // 旧实现按固定 8000 字从头截断，9718 字的页面尾部（修复落点）永远进不了 prompt。
    it('9718 字的页面在 120k 总预算下整页进入 prompt，且不标截断', async () => {
      const body = `${'推导行列式的几何意义。'.repeat(880)}结尾句。`;
      expect(body.length).toBeGreaterThan(8_000);
      expect(body.length).toBeLessThan(12_000);
      setPages([{ slug: 'a', content: body }, { slug: 'b', content: '# B' }]);
      const item = contradictionFinding();
      generateMock.mockResolvedValue({
        decisions: [{ findingId: semanticFindingId(item), status: 'resolved', reason: 'ok' }],
      });

      await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [item],
        shouldCancel: () => false,
      });

      const payload = JSON.parse(String(generateMock.mock.calls[0][3]));
      const pageA = payload.pages.find((page: { slug: string }) => page.slug === 'a');
      expect(pageA.content).toBe(body);
      expect(pageA.truncated).toBeUndefined();
    });

    it('多页争抢预算时后面的页也拿得到正文，不被第一页吃光', async () => {
      setPages([
        { slug: 'a', content: 'A'.repeat(90_000) },
        { slug: 'b', content: 'B'.repeat(90_000) },
      ]);
      const item = finding('contradiction', 'a', 'a 与 b 冲突', {
        evidence: [{ pageSlug: 'a', quote: 'AAA' }, { pageSlug: 'b', quote: 'BBB' }],
      });
      generateMock.mockResolvedValue({
        decisions: [{ findingId: semanticFindingId(item), status: 'resolved', reason: 'ok' }],
      });

      await recheckFixSemanticPostconditions({
        subject,
        scope: { ...scope, touchedSlugs: ['a', 'b'], updatedSlugs: ['a', 'b'] },
        findings: [item],
        shouldCancel: () => false,
      });

      const payload = JSON.parse(String(generateMock.mock.calls[0][3]));
      const lengths = payload.pages.map((page: { content: string }) => page.content.length);
      expect(payload.pages).toHaveLength(2);
      expect(Math.min(...lengths)).toBeGreaterThan(10_000);
      expect(payload.pages.every((page: { truncated?: boolean }) => page.truncated)).toBe(true);
    });

    it('页面装不下时以证据引文为中心开窗', async () => {
      const body = `${'前'.repeat(80_000)}【冲突句】${'后'.repeat(80_000)}`;
      setPages([{ slug: 'a', content: body }]);
      const item = finding('contradiction', 'a', 'a 自相矛盾', {
        evidence: [{ pageSlug: 'a', quote: '【冲突句】' }],
      });
      generateMock.mockResolvedValue({
        decisions: [{ findingId: semanticFindingId(item), status: 'resolved', reason: 'ok' }],
      });

      await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [item],
        shouldCancel: () => false,
      });

      const payload = JSON.parse(String(generateMock.mock.calls[0][3]));
      expect(payload.pages[0].content).toContain('【冲突句】');
      expect(payload.pages[0].truncated).toBe(true);
    });

    it('异常长 Subject 描述也不能突破最终 prompt 字符硬上限', async () => {
      const item = contradictionFinding();
      generateMock.mockResolvedValue({
        decisions: [{ findingId: semanticFindingId(item), status: 'resolved', reason: 'ok' }],
      });

      await recheckFixSemanticPostconditions({
        subject: { ...subject, description: 'x'.repeat(200_000) },
        scope,
        findings: [item],
        shouldCancel: () => false,
      });

      expect(String(generateMock.mock.calls[0][3]).length).toBeLessThanOrEqual(
        MAX_SEMANTIC_PROMPT_CHARS,
      );
    });
  });

  describe('失败与取消', () => {
    // D3：复检调用失败只污染 contradiction —— missing-crossref 的确定性结论与模型无关。
    it('模型异常时 crossref 的确定性结论不受污染', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      setPages([
        { slug: 'a', content: '# A\n见 [[b]] 一节。' },
        { slug: 'b', content: '# B' },
      ]);
      const contradiction = contradictionFinding();
      const crossref = crossrefFinding();
      generateMock.mockRejectedValue(new Error('gateway 524 timeout'));

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [contradiction, crossref],
        shouldCancel: () => false,
      });

      expect(result.status).toBe('failed');
      expect(result.resolvedFindingIds).toEqual([crossref.id]);
      expect(result.residualFindings).toEqual([
        expect.objectContaining({ type: 'contradiction' }),
      ]);
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
    });

    // 原实现只把真因 console.warn 进 worker 终端，落库的恒是一句固定文案，
    // 用户和排障者在 UI 上永远看不到「到底为什么没验成」。
    it('落库的 error 带上脱敏后的真实原因，而不是固定文案', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      generateMock.mockRejectedValue(new Error('gateway 524 timeout'));

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [contradictionFinding()],
        shouldCancel: () => false,
      });

      expect(result.error).toContain('gateway 524 timeout');
      warn.mockRestore();
    });

    it('原因里的凭证被遮蔽，且不带模型原始输出', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const error = Object.assign(
        new Error('rejected: Authorization: Bearer sk-abcdefgh12345678'),
        { text: '模型吐出来的整页 wiki 正文' },
      );
      generateMock.mockRejectedValue(error);

      const result = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [contradictionFinding()],
        shouldCancel: () => false,
      });

      expect(result.error).not.toContain('sk-abcdefgh12345678');
      expect(result.error).toContain('***');
      expect(result.error).not.toContain('整页 wiki 正文');
      warn.mockRestore();
    });

    // 同一条 lint 路由上，lint-semantic / query-intent / research-brief 都带了
    // schemaRetries，唯独这个调用点没带（commit 04b76a78 漏掉），代理侧结构化输出
    // 偶发漂移时零重试直接判失败。
    it('结构化输出带 1 次 schema 重试，与 lint-semantic 对齐', async () => {
      const item = contradictionFinding();
      generateMock.mockResolvedValue({
        decisions: [{ findingId: semanticFindingId(item), status: 'resolved', reason: 'ok' }],
      });

      await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [item],
        shouldCancel: () => false,
      });

      expect(generateMock.mock.calls[0][5]).toEqual({
        usageSubjectId: subject.id,
        schemaRetries: 1,
      });
    });

    it('调用前或调用后取消都返回 failed，不把任何 finding 判为已解决', async () => {
      setPages([
        { slug: 'a', content: '# A\n见 [[b]] 一节。' },
        { slug: 'b', content: '# B' },
      ]);
      const before = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [contradictionFinding(), crossrefFinding()],
        shouldCancel: () => true,
      });
      expect(generateMock).not.toHaveBeenCalled();
      expect(before.status).toBe('failed');
      expect(before.resolvedFindingIds).toEqual([]);
      expect(before.residualFindings).toHaveLength(2);

      const item = contradictionFinding();
      generateMock.mockResolvedValue({
        decisions: [{ findingId: semanticFindingId(item), status: 'resolved', reason: 'ok' }],
      });
      let checks = 0;
      const after = await recheckFixSemanticPostconditions({
        subject,
        scope,
        findings: [item],
        shouldCancel: () => ++checks > 1,
      });

      expect(generateMock).toHaveBeenCalledOnce();
      expect(after.status).toBe('failed');
      expect(after.resolvedFindingIds).toEqual([]);
      expect(after.residualFindings).toHaveLength(1);
    });
  });

  it.each([
    ['空 finding', [] as EnrichedLintFinding[]],
    ['纯确定性 finding', [finding('broken-link', 'a', 'broken')]],
  ])('%s 不调用模型并返回 clean', async (_name, findings) => {
    const result = await recheckFixSemanticPostconditions({
      subject,
      scope,
      findings,
      shouldCancel: () => false,
    });

    expect(generateMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      status: 'clean',
      residualFindings: [],
      resolvedFindingIds: [],
      error: null,
    });
  });
});
