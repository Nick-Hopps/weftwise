import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReadingRing } from '../reading-ring';

describe('ReadingRing', () => {
  it('已读显示完成圆点，未读显示空环，阅读中显示进度弧', () => {
    const done = renderToStaticMarkup(<ReadingRing progress={100} />);
    expect(done).toContain('bg-success');
    expect(done).toContain('lucide-check');
    expect(done).not.toContain('stroke-dasharray');
    const unread = renderToStaticMarkup(<ReadingRing progress={0} />);
    expect(unread).toContain('stroke-foreground-tertiary/85');
    expect(unread).not.toContain('stroke-dasharray');
    const partial = renderToStaticMarkup(<ReadingRing progress={42} />);
    expect(partial).toContain('stroke-dasharray="42 100"');
    expect(partial).toContain('stroke-accent');
  });
});
