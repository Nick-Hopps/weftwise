// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useUIStore } from '@/stores/ui-store';
import { rememberSearch } from '@/lib/reading-navigation';
import WikiReadingView from '../wiki-reading-view';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock('../use-page-read-beacon', () => ({ usePageReadBeacon: () => {} }));
vi.mock('../highlights-layer', () => ({ HighlightsLayer: () => null }));
vi.mock('../explain-cards-layer', () => ({ ExplainCardsLayer: () => null }));
vi.mock('../page-renderer', () => ({
  default: () => (
    <div className="wiki-prose">
      <h2 id="chapter" data-md-block-start="0" data-md-block-end="10">
        Chapter
      </h2>
      <p data-md-block-start="12" data-md-block-end="16">
        test
      </p>
    </div>
  ),
}));
const originalScrollTo = HTMLElement.prototype.scrollTo;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useUIStore.setState(useUIStore.getInitialState());
  localStorage.removeItem('wiki:split');
  HTMLElement.prototype.scrollTo = originalScrollTo;
});

it.each(['history', 'search', 'heading', 'resume', 'resume-cached', 'resume-cached-main'])(
  '首次渲染恢复分栏后在最终容器执行 %s 定位',
  async (intent) => {
    const version = 'a'.repeat(64);
    const position = { ratio: 0.73, headingId: null, block: null };
    const path = '/wiki/a?s=ml' + (intent === 'heading' ? '#chapter' : '');
    history.replaceState({}, '', path);
    if (intent === 'history')
      history.replaceState(
        {
          weftwiseReading: {
            key: JSON.stringify(['one', 'a']),
            bodyVersion: version,
            href: location.href,
            location: position,
          },
        },
        '',
      );
    if (intent === 'search') rememberSearch('one', 'a', 'test', '');
    const single = intent === 'resume-cached-main';
    localStorage.setItem('wiki:split', single ? '0' : '1');
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
    useUIStore.setState({ currentSubjectId: 'one', currentSubjectSlug: 'ml' });
    const response = {
      bodyVersion: version,
      record: {
        slug: 'a',
        revision: 'rev-1',
        locationVersion: version,
        location: position,
        furthest: 73,
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url.includes('/sources')
            ? { sources: [] }
            : url.includes('progress')
              ? response
              : { highlights: [], cards: [] },
        ),
      ),
    );
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(1600);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);
    // scroll:false 导航时上一页的主滚动区可能尚未归零。
    const offsets = new WeakMap<Element, number>();
    vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
      return offsets.get(this) ?? (this.id === 'main-content' ? 250 : 0);
    });
    vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, top: number) {
      offsets.set(this, top);
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    HTMLElement.prototype.scrollTo = function (this: HTMLElement, opts: ScrollToOptions) {
      this.scrollTop = opts.top!;
    } as typeof originalScrollTo;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const article = this.closest('.wiki-reading-container');
      const scroll = article?.classList.contains('overflow-y-auto') ? article : this.closest('main');
      const y =
        (this.id === 'chapter' ? 210 : this.nodeName === 'P' ? 685 : 0) -
        (this.dataset.mdBlockStart != null ? (scroll?.scrollTop ?? 0) : 0);
      return new DOMRect(0, y, 600, this.nodeName === 'P' ? 300 : 80);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    if (intent.startsWith('resume-cached')) {
      client.setQueryData(['reading-progress', 'one', 'a'], {
        ...response,
        record: { ...response.record, location: { ...position, ratio: 0.25 } },
      });
    }
    const view = render(
      <QueryClientProvider client={client}>
        <main id="main-content">
          <WikiReadingView
            content={'## Chapter\n\ntest'}
            slug="a"
            title="A"
            subjectSlug="ml"
            sourceCount={1}
            tags={[]}
            sources={[]}
            created=""
            updated=""
            titleSlugMap={{}}
            editHref="/wiki/edit/a"
            backlinks={[]}
            reading={{ subjectId: 'one', bodyVersion: version, resume: intent.startsWith('resume') }}
          />
        </main>
      </QueryClientProvider>,
    );
    if (!single) await waitFor(() => expect(view.container.querySelector('[data-source-column]')).toBeTruthy());
    const article = view.container.querySelector(single ? '#main-content' : '.wiki-reading-container')!;
    const expected = intent === 'search' ? 535 : intent === 'heading' ? 178 : 730;
    await waitFor(() => expect(article.scrollTop).toBe(expected));
    article.dispatchEvent(new Event('scroll'));
    expect(article.scrollTop).toBe(expected);
    if (intent === 'search') expect(article.querySelector('[data-reading-match]')).toBeTruthy();
    client.clear();
  },
);
