import { describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import {
  FIGURE_ATTEMPTS_PER_JOB,
  FIGURE_MAX_GENERATIONS,
  buildFigurePrompt,
  createFigureAttemptBudget,
  generateCheckedFigure,
  toCheckImage,
  toStoredImage,
  type CheckedFigureDeps,
  type CheckedFigureEvent,
} from '../checked-figure';
import type { FigureCheckVerdict } from '@/server/llm/prompts/figure-check-prompt';

/**
 * 公共能力「生成 → 核查 → 重画」（spec 2026-12-01-figure-slots）。
 * 生图与核查都用假实现注入：这里锁的是编排——几次生成、失败时反馈什么、什么时候放弃、
 * 失败路径绝不返回资产。
 */

const ITEMS = ['一张横向的吉他指板示意图。', '三个实心圆点，圆点内写「C」。'];
const PASS: FigureCheckVerdict = { ok: true, problems: [] };
const fail = (...problems: string[]): FigureCheckVerdict => ({ ok: false, problems });

function fakeDeps(script: {
  verdicts?: Array<FigureCheckVerdict | Error>;
  generate?: Array<'ok' | Error>;
  configured?: boolean;
}) {
  const prompts: string[] = [];
  const verdicts = [...(script.verdicts ?? [])];
  const gens = [...(script.generate ?? [])];
  let n = 0;
  const deps: CheckedFigureDeps = {
    isCheckConfigured: () => script.configured ?? true,
    generate: vi.fn(async ({ buildPrompt }) => {
      prompts.push(buildPrompt(false));
      const next = gens.shift() ?? 'ok';
      if (next instanceof Error) throw next;
      n += 1;
      return { bytes: new Uint8Array([n]) };
    }),
    check: vi.fn(async () => {
      const next = verdicts.shift() ?? PASS;
      if (next instanceof Error) throw next;
      return next;
    }),
    toCheckImage: vi.fn(async (bytes) => ({ data: bytes, mediaType: 'image/jpeg' })),
    toStoredImage: vi.fn(async () => new Uint8Array([9, 9, 9])),
  };
  return { deps, prompts };
}

const run = (deps: CheckedFigureDeps, extra: Partial<Parameters<typeof generateCheckedFigure>[0]> = {}) =>
  generateCheckedFigure(
    { caption: '八度形状', items: ITEMS, subjectSlug: 'music', budget: createFigureAttemptBudget(), ...extra },
    deps,
  );

describe('generateCheckedFigure', () => {
  it.each(['首次核查', '重试核查', '重画'])('另一页冲突后不再发起%s', async stage => {
    const { deps } = fakeDeps({ verdicts: [stage === '重试核查' ? new Error('offline') : fail('错位')] });
    const conflict = new Error('page changed');
    const assertCanDispatch = () => {
      if (stage === '首次核查' ? vi.mocked(deps.generate).mock.calls.length : vi.mocked(deps.check).mock.calls.length) {
        throw conflict;
      }
    };
    await expect(run(deps, { assertCanDispatch })).rejects.toBe(conflict);
    expect(deps.generate).toHaveBeenCalledTimes(1);
    expect(deps.check).toHaveBeenCalledTimes(stage === '首次核查' ? 0 : 1);
  });

  it('一次通过：返回 WebP 资产与页面可用的地址', async () => {
    const { deps, prompts } = fakeDeps({});
    const result = await run(deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.generations).toBe(1);
    expect(result.output.alt).toBe('八度形状');
    expect(result.output.path).toMatch(/^assets\/music\/[0-9a-f-]{36}\.webp$/);
    expect(result.output.url).toBe(`/api/${result.output.path}`);
    expect(result.asset).toEqual({ path: result.output.path, content: Buffer.from([9, 9, 9]).toString('base64'), mediaType: 'image/webp' });
    expect(deps.generate).toHaveBeenCalledTimes(1);
    expect(prompts[0]).not.toContain('previous attempt');
  });

  it('重画后通过：第二次的提示词带上一张未满足的条目', async () => {
    const { deps, prompts } = fakeDeps({ verdicts: [fail('2. 三个实心圆点 — 只有两个圆点'), PASS] });
    const result = await run(deps);
    expect(result.ok).toBe(true);
    expect(result.generations).toBe(2);
    expect(prompts[1]).toContain('previous attempt');
    expect(prompts[1]).toContain('只有两个圆点');
    // 存下来的是通过核查的那一张，而不是第一张
    expect(vi.mocked(deps.toStoredImage).mock.calls).toEqual([[new Uint8Array([2]), undefined]]);
  });

  it('把调用方的 style 传给入库转码', async () => {
    const { deps } = fakeDeps({});
    await run(deps, { style: 'illustration' });
    expect(vi.mocked(deps.toStoredImage).mock.calls[0][1]).toBe('illustration');
  });

  it(`连续 ${FIGURE_MAX_GENERATIONS} 张都不合格：失败，带最后一次的问题，不返回资产`, async () => {
    const { deps } = fakeDeps({ verdicts: [fail('a'), fail('b'), fail('c')] });
    const result = await run(deps);
    expect(result).toEqual({ ok: false, reason: 'check-failed', problems: ['c'], generations: 3 });
    expect(deps.generate).toHaveBeenCalledTimes(3);
    expect(deps.toStoredImage).not.toHaveBeenCalled();
  });

  it('核查调用出错：同一张图重试一次，成功即按结果走', async () => {
    const { deps } = fakeDeps({ verdicts: [new Error('524'), PASS] });
    const result = await run(deps);
    expect(result.ok).toBe(true);
    expect(deps.generate).toHaveBeenCalledTimes(1);
    expect(deps.check).toHaveBeenCalledTimes(2);
  });

  it('核查调用连续出错两次：这一张按未通过处理，接着重画', async () => {
    const { deps, prompts } = fakeDeps({ verdicts: [new Error('524'), new Error('524'), PASS] });
    const result = await run(deps);
    expect(result.ok).toBe(true);
    expect(result.generations).toBe(2);
    // 核查调用失败不是图的问题，不写进重画提示词
    expect(prompts[1]).not.toContain('524');
  });

  it('核查路由未配置：直接失败，一次生图都不发生', async () => {
    const { deps } = fakeDeps({ configured: false });
    const result = await run(deps);
    expect(result).toEqual({ ok: false, reason: 'check-not-configured', problems: [], generations: 0 });
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('任务生图额度已用完：直接失败，不生图', async () => {
    const { deps } = fakeDeps({});
    const budget = createFigureAttemptBudget(0);
    expect(await run(deps, { budget })).toEqual({ ok: false, reason: 'job-budget-exhausted', problems: [], generations: 0 });
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('重画到一半额度用完：停下，带上已知的问题', async () => {
    const { deps } = fakeDeps({ verdicts: [fail('a'), fail('b'), PASS] });
    const budget = createFigureAttemptBudget(2);
    expect(await run(deps, { budget })).toEqual({ ok: false, reason: 'job-budget-exhausted', problems: ['b'], generations: 2 });
    expect(budget.used).toBe(2);
  });

  it('生图每次都报错：失败原因是 generation-failed', async () => {
    const { deps } = fakeDeps({ generate: [new Error('boom'), new Error('boom'), new Error('boom')] });
    const result = await run(deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('generation-failed');
    expect(result.problems[0]).toContain('boom');
    expect(deps.check).not.toHaveBeenCalled();
  });

  it('生图报错一次后成功：照常核查并通过', async () => {
    const { deps } = fakeDeps({ generate: [new Error('boom'), 'ok'] });
    const result = await run(deps);
    expect(result.ok).toBe(true);
    expect(result.generations).toBe(2);
  });

  it('调用方取消：不吞掉，原样抛出', async () => {
    const controller = new AbortController();
    const { deps } = fakeDeps({});
    vi.mocked(deps.generate).mockImplementation(async () => {
      controller.abort(new Error('cancelled'));
      throw new Error('aborted');
    });
    await expect(run(deps, { abortSignal: controller.signal })).rejects.toThrow();
  });

  it('逐步发出事件：生成、核查未通过、通过', async () => {
    const { deps } = fakeDeps({ verdicts: [fail('x'), PASS] });
    const events: CheckedFigureEvent[] = [];
    await run(deps, { onEvent: (e) => events.push(e) });
    expect(events).toEqual([
      { phase: 'check-failed', generation: 1, problems: ['x'] },
      { phase: 'passed', generation: 2 },
    ]);
  });

  it('把图类型与宽高比交给生图', async () => {
    const { deps, prompts } = fakeDeps({});
    await run(deps, { style: 'illustration', aspectRatio: '3:4' });
    expect(vi.mocked(deps.generate).mock.calls[0][0].aspectRatio).toBe('3:4');
    expect(prompts[0]).toContain('educational illustration');
  });
});

describe('createFigureAttemptBudget', () => {
  it(`缺省上限 ${FIGURE_ATTEMPTS_PER_JOB}，用完后不再放行`, () => {
    const budget = createFigureAttemptBudget();
    expect(budget.limit).toBe(30);
    for (let i = 0; i < 30; i += 1) expect(budget.tryConsume()).toBe(true);
    expect(budget.tryConsume()).toBe(false);
    expect(budget.used).toBe(30);
  });
});

describe('buildFigurePrompt', () => {
  it('diagram（缺省）：按实物本来的样子画的包装语 + 带序号的规格', () => {
    const prompt = buildFigurePrompt({ caption: '八度形状', items: ITEMS });
    // 包装语是实测定稿的文字，首句与末句整句锁住；白底要留着，入库前按白底裁留白。
    expect(prompt).toContain(
      'Draw one clean technical diagram for a textbook, showing the object the way it really looks. Accuracy matters more than style.\n',
    );
    expect(prompt).toContain(
      '\nWhite background. Give the object its natural colours and simple, flat shading so it is recognisable as the real thing; keep marks, lines and text crisp and high-contrast against it. No title, no caption, no watermark.\n',
    );
    // 旧包装语的两处「只画深色线稿」要求已去掉（2026-12-02 实测，见 spec）。
    expect(prompt).not.toContain('dark lines');
    expect(prompt).not.toContain('flat, technical diagram');
    // 仍禁止多画元素和标签，但不再禁「装饰」：它和「按实物本色画」那句相互拉扯。
    expect(prompt).toContain('Do not add any element or label that the specification does not list.');
    expect(prompt.split('\nSubject (context only')[0]).not.toContain('decoration');
    expect(prompt).toContain('never on a boundary line between two cells');
    expect(prompt).toContain('Subject (context only, do not render this sentence): 八度形状');
    expect(prompt).toContain('1. 一张横向的吉他指板示意图。\n2. 三个实心圆点，圆点内写「C」。');
  });

  it('illustration：插画包装语，不带示意图那套白底与实物本色的要求', () => {
    const prompt = buildFigurePrompt({ style: 'illustration', caption: '青铜鼎', items: ['一件青铜鼎。'] });
    expect(prompt).toContain('educational illustration');
    expect(prompt).toContain('every counted part must be clearly visible');
    expect(prompt).not.toContain('technical diagram');
  });

  it('重画时列出上一张的问题；需要时附上宽高比', () => {
    const prompt = buildFigurePrompt({ caption: 'x', items: ['a'], feedback: ['2. b — 少了一个'], aspectRatio: '16:9' });
    expect(prompt).toContain('The previous attempt was rejected');
    expect(prompt).toContain('- 2. b — 少了一个');
    expect(prompt).toContain('Aspect ratio: 16:9');
  });
});

describe('图片转码（真实 sharp）', () => {
  const png = () => sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#3366cc' } }).png().toBuffer();

  it('核查用图：长边缩到 1024 的 JPEG', async () => {
    const image = await toCheckImage(new Uint8Array(await png()));
    const meta = await sharp(image.data).metadata();
    expect(image.mediaType).toBe('image/jpeg');
    expect(meta.format).toBe('jpeg');
    expect([meta.width, meta.height]).toEqual([1024, 512]);
  });

  it('核查用图：本来就小的图不放大', async () => {
    const small = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#fff' } }).png().toBuffer();
    const meta = await sharp((await toCheckImage(new Uint8Array(small))).data).metadata();
    expect([meta.width, meta.height]).toEqual([300, 200]);
  });

  it('入库用图：插画是原尺寸的 WebP', async () => {
    const meta = await sharp(await toStoredImage(new Uint8Array(await png()), 'illustration')).metadata();
    expect(meta.format).toBe('webp');
    expect([meta.width, meta.height]).toEqual([2000, 1000]);
  });

  it('入库用图：四周留白被裁掉，只留内容和一圈边距', async () => {
    const content = await sharp({ create: { width: 900, height: 200, channels: 3, background: '#111' } }).png().toBuffer();
    const padded = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: '#fff' } })
      .composite([{ input: content, left: 300, top: 400 }])
      .png()
      .toBuffer();

    const meta = await sharp(await toStoredImage(new Uint8Array(padded))).metadata();
    expect(meta.format).toBe('webp');
    // 裁到 954×254 后再把长边缩到 640
    expect([meta.width, meta.height]).toEqual([640, 170]);

    // 插画是满幅画面，包装语不要求白底：原尺寸入库，不裁
    const illustration = await sharp(await toStoredImage(new Uint8Array(padded), 'illustration')).metadata();
    expect([illustration.width, illustration.height]).toEqual([1536, 1024]);
  });
});
