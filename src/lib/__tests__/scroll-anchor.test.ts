// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  computeScrollCorrection, consumeOutlineScroll, findScrollContainer, firstBlockBelow, followOutlineBy,
} from '../scroll-anchor';

it('只消费目录跟随到达的实际位置，合并事件和同帧手动接管时不会误吞滚动', () => {
  const panel = document.createElement('div');
  const main = document.createElement('main');
  followOutlineBy(panel, 32);
  followOutlineBy(panel, 14);
  expect(consumeOutlineScroll(main)).toBe(false);
  expect(consumeOutlineScroll(panel)).toBe(true);
  expect(consumeOutlineScroll(panel)).toBe(false);
  followOutlineBy(panel, 0);
  expect(consumeOutlineScroll(panel)).toBe(false);
  followOutlineBy(panel, -10);
  panel.scrollTop = 100;
  expect(consumeOutlineScroll(panel)).toBe(false);
  panel.scrollTop = 36;
  expect(consumeOutlineScroll(panel)).toBe(false);
});

it('按实时底边定位正文，跳过恰好到达阅读线的段落，文末不回跳', () => {
  const blocks = [0, 20, 40].map((top) => {
    const block = document.createElement('p');
    block.getBoundingClientRect = () => new DOMRect(0, top, 100, 20);
    return block;
  });
  expect(firstBlockBelow([], 0)).toBeUndefined();
  expect(firstBlockBelow(blocks, -5)).toBe(blocks[0]);
  expect(firstBlockBelow(blocks, 20)).toBe(blocks[1]);
  expect(firstBlockBelow(blocks, 60)).toBeUndefined();
  blocks[0].getBoundingClientRect = () => new DOMRect(0, 0, 100, 28);
  expect(firstBlockBelow(blocks, 20)).toBe(blocks[0]);
});

describe('computeScrollCorrection', () => {
  it('锚点被上方新增内容顶下去时，向下补偿等量像素', () => {
    // 记录时锚点块在容器视口 200px 处；正文插入后它掉到 1400px（上方多了 1200px）
    expect(computeScrollCorrection(200, 1400, 6000)).toBe(7200);
  });

  it('锚点因卡片收起/删除而上移时，向上补偿', () => {
    expect(computeScrollCorrection(200, -1000, 6000)).toBe(4800);
  });

  it('位置没变则不动（返回原 scrollTop，调用方可据此跳过写入）', () => {
    expect(computeScrollCorrection(200, 200, 6000)).toBe(6000);
  });

  it('不返回负值：补偿后越过顶端时夹到 0', () => {
    expect(computeScrollCorrection(500, 100, 200)).toBe(0);
  });
});

describe('findScrollContainer', () => {
  it('取最近的可滚动祖先', () => {
    const outer = document.createElement('div');
    outer.style.overflowY = 'auto';
    const middle = document.createElement('div');
    const inner = document.createElement('p');
    middle.appendChild(inner);
    outer.appendChild(middle);
    document.body.appendChild(outer);

    expect(findScrollContainer(inner)).toBe(outer);
    document.body.removeChild(outer);
  });

  it('没有可滚动祖先时回落到文档滚动元素', () => {
    const el = document.createElement('p');
    document.body.appendChild(el);
    expect(findScrollContainer(el)).toBe(document.scrollingElement);
    document.body.removeChild(el);
  });
});
