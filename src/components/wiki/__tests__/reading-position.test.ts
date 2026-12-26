// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { fnv1a } from '@/lib/stable-hash';
import { capturePosition, restorePosition, measureBody, findSearchBlock } from '../reading-position';

afterEach(() => {
  document.body.replaceChildren();
});
const content = '## Intro\n\nAlpha\n\nBeta';
function setup() {
  document.body.innerHTML =
    '<main><div class="root"><div class="wiki-article-toc-compact"></div><div class="wiki-prose"><h2 id="intro" data-md-block-start="0" data-md-block-end="8">Intro</h2><p data-md-block-start="10" data-md-block-end="15">A<strong>lph</strong>a<span class="katex-mathml">secret</span></p><p data-md-block-start="17" data-md-block-end="21">Beta</p></div></div></main>';
  const outer = document.querySelector('main')!;
  const root = document.querySelector<HTMLElement>('.root')!;
  const prose = root.querySelector<HTMLElement>('.wiki-prose')!;
  const [h, a, b] = Array.from(prose.children) as HTMLElement[];
  Object.defineProperties(outer, { scrollHeight: { value: 2200 }, clientHeight: { value: 600 } });
  const rect = (el: Element, top: number, height: number, sticky = false) => {
    el.getBoundingClientRect = () =>
      ({
        top: top - (sticky ? 0 : outer.scrollTop),
        bottom: top + height - (sticky ? 0 : outer.scrollTop),
        height,
      }) as DOMRect;
  };
  rect(outer, 60, 600, true);
  rect(root.firstElementChild!, 60, 40, true);
  rect(prose, 260, 1200);
  rect(h, 260, 50);
  rect(a, 390, 200);
  rect(b, 910, 550);
  outer.scrollTop = 308;
  outer.scrollTo = vi.fn((opts: ScrollToOptions) => {
    outer.scrollTop = opts.top!;
  }) as typeof outer.scrollTo;
  return { outer, root, h, a, b, prose, rect };
}

it('以紧凑目录下方为基准保存段内位置，行宽改变后恢复相同比例，回到顶部不跳过标题', () => {
  const { outer, root, a, rect } = setup();
  const saved = capturePosition(root, outer, content);
  expect(saved).toEqual({
    ratio: 308 / 1600,
    headingId: 'intro',
    block: { start: 10, signature: fnv1a('Alpha'), offset: 0.25 },
  });
  outer.scrollTop = 0;
  const top = capturePosition(root, outer, content);
  expect(top).toEqual({ ratio: 0, block: null, headingId: null });
  rect(a, 620, 400);
  restorePosition(root, outer, content, saved, true);
  expect(outer.scrollTop).toBe(588);
  restorePosition(root, outer, content, top, true);
  expect(outer.scrollTop).toBe(0);
});

it('旧历史和越界的段前距离按段首恢复，段内位置不会额外扣留白', () => {
  const { outer, root } = setup();
  const inside = capturePosition(root, outer, content);
  outer.scrollTop = 251;
  const before = capturePosition(root, outer, content);
  for (const gap of [undefined, -1, 49, Number.NaN]) {
    restorePosition(root, outer, content, before, true, gap);
    expect(outer.scrollTop).toBe(258);
  }
  restorePosition(root, outer, content, inside, true, 7);
  expect(outer.scrollTop).toBe(308);
  outer.scrollTop = 209;
  expect(capturePosition(root, outer, content).block).toBeNull();
});

it('正文变化后匹配唯一段落，重复时退到同章节，章节也消失则按全页比例', () => {
  const { outer, root, h, a, b } = setup();
  const saved = capturePosition(root, outer, content);
  a.dataset.mdBlockStart = '11';
  a.dataset.mdBlockEnd = '16';
  b.dataset.mdBlockStart = '18';
  b.dataset.mdBlockEnd = '23';
  outer.scrollTop = 0;
  restorePosition(root, outer, ' ' + content, saved, false);
  expect(outer.scrollTop).toBe(308);
  restorePosition(root, outer, ' ' + content.replace('Beta', 'Alpha'), saved, false);
  expect(outer.scrollTop).toBe(128);
  h.id = 'changed';
  restorePosition(root, outer, ' ' + content.replace('Beta', 'Omega'), saved, false);
  expect(outer.scrollTop).toBe(308);
});

it('在文末确认进度，不把关联和推荐算入分母，当前短文可重新变成长文', () => {
  const { outer, root, rect, prose } = setup();
  outer.scrollTop = 400;
  expect(measureBody(root, outer)).toEqual({ scrollable: true, progress: 50 });
  outer.scrollTop = 1300;
  expect(measureBody(root, outer).progress).toBe(100);
  rect(prose, 260, 130);
  expect(measureBody(root, outer)).toEqual({ scrollable: false, progress: 100 });
  rect(prose, 260, 1700);
  expect(measureBody(root, outer).scrollable).toBe(true);
});

it('保存靠近文末的位置只测量对数级标题，未抵达首个标题时不附加章节', () => {
  const { root, outer, prose, h } = setup();
  h.removeAttribute('id');
  let reads = 0;
  for (let index = 0; index < 256; index++) {
    const heading = document.createElement('h3');
    heading.id = 'section-' + index;
    heading.getBoundingClientRect = () => {
      reads++;
      return new DOMRect(0, index * 3 + 261 - outer.scrollTop, 400, 3);
    };
    prose.append(heading);
  }
  outer.scrollTop = 880;
  expect(capturePosition(root, outer, content).headingId).toBe('section-250');
  expect(reads).toBeLessThanOrEqual(9);
  outer.scrollTop = 100;
  expect(capturePosition(root, outer, content).headingId).toBeNull();
});

it('优先匹配可见文本中的整句，其次命中片段，不修改嵌套标记', () => {
  const { root, a, b } = setup();
  expect(findSearchBlock(root, ['ＢｅＴａ', 'alpha'])).toBe(b);
  expect(findSearchBlock(root, ['missing phrase', 'alpha'])).toBe(a);
  expect(findSearchBlock(root, ['secret', ' '])).toBeNull();
  expect(a.querySelector('strong')?.textContent).toBe('lph');
});

it('定位不命中隐藏的首标题或尚未展开的答案，展开后可定位且不改写原节点', () => {
  const { root, prose, h, b } = setup();
  const title = document.createElement('h1');
  title.dataset.mdBlockStart = '0';
  title.dataset.mdBlockEnd = '3';
  title.textContent = 'Beta';
  prose.prepend(title);
  h.innerHTML = 'Question<div data-quiz-answer hidden>Beta</div>';
  expect(findSearchBlock(root, ['Beta'])).toBe(b);
  expect(h.lastElementChild?.hasAttribute('hidden')).toBe(true);
  h.lastElementChild?.removeAttribute('hidden');
  expect(findSearchBlock(root, ['Beta'])).toBe(h);
});
