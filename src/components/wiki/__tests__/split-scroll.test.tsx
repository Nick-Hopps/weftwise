// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import WikiReadingView from '../wiki-reading-view';

const beacon = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/hooks/use-explain-cards', () => ({ useExplainCards: () => ({ cards: [] }) }));
vi.mock('@/hooks/use-highlights', () => ({ usePageHighlights: () => ({ highlights: [] }) }));
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => () => new Promise(() => {}) }));
vi.mock('@/lib/markdown-client', () => ({ renderMarkdown: () => null }));
vi.mock('../selection-ask-button', () => ({ SelectionAskButton: () => null }));
vi.mock('../explain-cards-layer', () => ({ ExplainCardsLayer: () => null }));
vi.mock('../highlights-layer', () => ({ HighlightsLayer: () => null }));
vi.mock('../page-renderer', () => ({ default: () => null }));
vi.mock('../use-page-read-beacon', () => ({ usePageReadBeacon: beacon }));
vi.mock('../article-toc', () => ({
  ArticleToc: ({ useContainerScroll }: { useContainerScroll: boolean }) =>
    <span>目录 {useContainerScroll ? '分栏' : '主区域'}</span>,
}));
vi.mock('../reading-progress', () => ({
  ReadingProgress: ({ useContainerScroll }: { useContainerScroll: boolean }) =>
    <span>进度 {useContainerScroll ? '分栏' : '主区域'}</span>,
}));

afterEach(() => {
  cleanup();
  localStorage.removeItem('wiki:split');
  vi.unstubAllGlobals();
});

it('打开来源时，目录、阅读进度和读完判定都跟随实际滚动区域，窗口跨断点后一起切换', () => {
  const media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('matchMedia', () => media);
  localStorage.setItem('wiki:split', '1');
  render(<WikiReadingView
    content={'## Intro\n## Summary'} slug="a" title="A" subjectSlug="study"
    sourceCount={1} tags={[]} sources={[]} created="" updated="" titleSlugMap={{}}
    editHref="/wiki/edit/a" backlinks={[]}
  />);
  expect(screen.getByText('目录 主区域')).toBeTruthy();
  expect(screen.getByText('进度 主区域')).toBeTruthy();
  expect(beacon).toHaveBeenLastCalledWith(expect.objectContaining({ useContainerScroll: false }));
  media.matches = false;
  act(() => { media.dispatchEvent(new Event('change')); });
  expect(screen.getByText('目录 分栏')).toBeTruthy();
  expect(screen.getByText('进度 分栏')).toBeTruthy();
  expect(beacon).toHaveBeenLastCalledWith(expect.objectContaining({ useContainerScroll: true }));
});
