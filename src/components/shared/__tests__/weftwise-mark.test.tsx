// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { WeftwiseMark } from '../weftwise-mark';

function readSvg(path: string) {
  return new DOMParser().parseFromString(readFileSync(path, 'utf8'), 'image/svg+xml').documentElement;
}

function geometry(svg: Element) {
  return {
    viewBox: svg.getAttribute('viewBox'),
    transform: svg.querySelector('g')?.getAttribute('transform'),
    paths: Array.from(svg.querySelectorAll('path'), (path) => path.getAttribute('d')),
  };
}

it('应用、favicon、分享图源文件和 README 亮暗标志使用相同的双带轮廓与穿插顺序', () => {
  const reference = geometry(readSvg('docs/brand/weftwise-mark.svg'));
  expect(reference.paths).toHaveLength(3);
  const { container } = render(<WeftwiseMark size={30} />);
  const mark = container.querySelector('svg')!;
  expect(mark.getAttribute('width')).toBe('30');
  expect(mark.getAttribute('aria-hidden')).toBe('true');
  expect(geometry(mark)).toEqual(reference);
  expect(Array.from(mark.querySelectorAll('path'), (path) => path.getAttribute('fill'))).toEqual([
    'rgb(var(--brand-weft))',
    'rgb(var(--brand-warp))',
    'rgb(var(--brand-weft))',
  ]);
  const lockup = readSvg('docs/brand/weftwise-lockup.svg');
  expect(geometry(lockup).paths.slice(0, 3)).toEqual(reference.paths);
  expect(geometry(readSvg('src/app/icon.svg'))).toEqual(reference);
  expect(geometry(readSvg('docs/brand/weftwise-mark-dark.svg'))).toEqual(reference);
});
