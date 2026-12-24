// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import { ReadingDockProvider, useReadingDock } from '@/components/layout/reading-dock';
import { PageActions } from '../page-actions';
import PageRenderer from '../page-renderer';

afterEach(cleanup);

function ActionTarget() {
  return <div data-testid="top" ref={useReadingDock()?.setActionSlot} />;
}

it('页头只显示一次日期、预计时长和来源入口，桌面工具栏提供编辑和对照', () => {
  const toggle = vi.fn();
  const view = (desktop: boolean) => (
    <ReadingDockProvider>
      {desktop && <ActionTarget />}
      <PageRenderer
        content={'读'.repeat(360)}
        slug="p"
        title="Title"
        sources={['long-file-name.pdf']}
        tags={['transformers', 'attention']}
        created="2025-01-01"
        updated="2026-12-01"
        actions={<PageActions editHref="/edit" splitOn={false} sourceCount={1} onToggleSplit={toggle} />}
      />
    </ReadingDockProvider>
  );
  const tree = render(view(true));
  const top = within(screen.getByTestId('top'));
  const article = within(screen.getByRole('article'));
  expect(top.getByRole('link').getAttribute('href')).toBe('/edit');
  expect(article.queryByRole('link')).toBeNull();
  expect(article.getByText('About 2 min')).toBeTruthy();
  expect(article.queryByText('long-file-name.pdf')).toBeNull();
  expect(document.querySelector('header.paper-frontmatter')).toBeTruthy();
  expect(article.getAllByText(/transformers|attention/, { selector: '.paper-tag' })).toHaveLength(2);
  expect(document.querySelector('.paper-tags')?.firstElementChild?.textContent).toBe('transformers');
  expect(document.querySelectorAll('.paper-frontmatter .paper-meta-divider')).toHaveLength(1);
  expect(document.querySelector('.paper-frontmatter .paper-minutes')?.textContent).toBe('About 2 min');
  expect(document.querySelectorAll('time')).toHaveLength(1);
  expect((document.querySelector('.paper-stamp time') as HTMLTimeElement | null)?.dateTime).toBe('2026-12-01');
  expect(document.querySelector('time')?.dateTime).toBe('2026-12-01');
  fireEvent.click(top.getByRole('button', { name: 'Compare sources' }));
  fireEvent.click(article.getByRole('button', { name: 'Show 1 source documents' }));
  expect(toggle).toHaveBeenCalledTimes(2);
  tree.rerender(view(false));
  expect(article.getByRole('link').getAttribute('href')).toBe('/edit');
});

it('带主题的标签仍链接到标签页，对照激活态悬停保持同一套样式', () => {
  render(
    <ReadingDockProvider>
      <ActionTarget />
      <PageRenderer
        content={'读'.repeat(60)}
        slug="p"
        title="Title"
        tags={['transformers', 'meta']}
        subjectSlug="deep-learning"
        actions={<PageActions editHref="/edit" splitOn sourceCount={1} onToggleSplit={vi.fn()} />}
      />
    </ReadingDockProvider>,
  );
  const article = within(screen.getByRole('article'));
  const tagLink = article.getByRole('link');
  expect(tagLink.getAttribute('href')).toBe('/tags/transformers?s=deep-learning');
  expect(tagLink.querySelector('.paper-tag')?.textContent).toBe('transformers');
  expect(article.queryByText('meta')).toBeNull();
  const compare = within(screen.getByTestId('top')).getByRole('button', { name: 'End comparison' });
  expect(compare.getAttribute('aria-pressed')).toBe('true');
  expect(compare.className).toContain('bg-accent-subtle');
  expect(compare.className).toContain('text-accent-strong');
  expect(compare.className).toContain('hover:bg-accent-subtle');
  expect(compare.className).toContain('hover:text-accent-strong');
});

it('正文编辑时仅在同标签导航移交阅读现场，另开标签不影响当前页', () => {
  const transfer = vi.fn();
  render(
    <PageActions editHref="/edit" splitOn={false} sourceCount={1} onToggleSplit={vi.fn()} onEdit={transfer} />,
  );
  const link = screen.getByRole('link');
  link.addEventListener('click', (e) => e.preventDefault());
  fireEvent.click(link, { metaKey: true });
  expect(transfer).not.toHaveBeenCalled();
  fireEvent.click(link);
  expect(transfer).toHaveBeenCalledOnce();
});
