// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MermaidSvg } from '../mermaid-svg';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: async () => ({ svg: '<svg viewBox="0 0 1110 57" style="max-width:1110px;width:100%"></svg>' }),
  },
}));

afterEach(cleanup);

it('仅放大预览解除 Mermaid 自带的内联宽度上限，实际图宽跟随缩放', async () => {
  const view = render(<MermaidSvg code="graph LR; A-->B" ariaLabel="flow" naturalSize scale={2} />);
  const svg = await screen.findByRole('img');
  expect(svg.style.width).toBe('2220px');
  expect(svg.style.maxWidth).toBe('none');
  view.rerender(<MermaidSvg code="graph LR; A-->B" ariaLabel="flow" naturalSize scale={1.25} />);
  await waitFor(() => expect(svg.style.width).toBe('1388px'));
  view.rerender(<MermaidSvg code="graph LR; A-->B" ariaLabel="flow" />);
  await waitFor(() => expect(screen.getByRole('img').style.maxWidth).toBe('1110px'));
});
