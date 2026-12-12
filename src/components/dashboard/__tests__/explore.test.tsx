// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildExploration } from '../exploration';
import { Explorer } from '../explorer';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
afterEach(cleanup);

const pages = ['alpha', 'beta', 'gamma', 'island', 'log'].map((slug, index) => ({
  slug, title: slug.toUpperCase(), summary: 'Description of ' + slug, subjectId: 'a',
  updatedAt: '2026-11-' + (10 + index), tags: slug === 'log' ? ['meta'] : ['ideas'],
}));
const links = [
  ['alpha', 'beta'], ['alpha', 'beta'], ['beta', 'alpha'], ['gamma', 'beta'],
  ['beta', 'beta'], ['gamma', 'log'], ['alpha', 'missing'], ['beta', 'island', 'b'],
].map(([sourceSlug, targetSlug, targetSubjectId]) => ({
  sourceSlug, targetSlug, subjectId: 'a', targetSubjectId: targetSubjectId ?? 'a',
}));
const model = () => buildExploration('a', pages, links);

describe('探索首页', () => {
  it('按实际邻居数选择起点，区分双向与单向，丢弃不属于此图的关系', () => {
    const data = model();
    expect(data.pages.map(p => p.slug)).toEqual(['island', 'gamma', 'beta', 'alpha']);
    expect(data.initial).toBe('beta');
    expect(data.edges).toHaveLength(3);
    expect(data.edges).toContainEqual(['gamma', 'beta']);
    expect(buildExploration('a', [], links).initial).toBeNull();
  });

  it('选点在原地更新预览，能逐层探索、返回，并准确打开当前主题页面', () => {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const preview = () => screen.getByRole('region', { name: 'Page preview' });
    expect(within(preview()).getByRole('heading', { name: 'BETA' })).toBeTruthy();
    expect(within(preview()).getByText('Both ways')).toBeTruthy();
    expect(within(preview()).getByText('Links here')).toBeTruthy();
    const map = screen.getByRole('group', { name: 'Connected pages' });
    fireEvent.click(within(map).getByRole('button', { name: 'Explore GAMMA' }));
    expect(within(preview()).getByText('Description of gamma')).toBeTruthy();
    expect(within(preview()).getByRole('link', { name: 'Open page' }).getAttribute('href')).toBe('/wiki/gamma?s=ml');
    fireEvent.click(screen.getByRole('button', { name: 'Previous node' }));
    expect(within(preview()).getByText('Description of beta')).toBeTruthy();
    fireEvent.click(within(preview()).getByRole('button', { name: 'Explore ALPHA' }));
    expect(within(preview()).getByText('Description of alpha')).toBeTruthy();
  });

  it('键盘选择节点后焦点落在新中心，选择关联列表后焦点落在预览标题', () => {
    render(<Explorer data={model()} subjectSlug="ml" />);
    const map = screen.getByRole('group', { name: 'Connected pages' });
    const node = within(map).getByRole('button', { name: 'Explore GAMMA' });
    node.focus();
    fireEvent.click(node, { detail: 0 });
    expect(document.activeElement).toBe(within(map).getByRole('link', { name: 'Read GAMMA' }));
    const preview = screen.getByRole('region', { name: 'Page preview' });
    const related = within(preview).getByRole('button', { name: 'Explore BETA' });
    related.focus();
    fireEvent.click(related, { detail: 0 });
    expect(document.activeElement).toBe(within(preview).getByRole('heading', { name: 'BETA' }));
  });

  it('可以从列表切到无链接页面，空项目不产生虚构关系', () => {
    const { rerender } = render(<Explorer data={model()} subjectSlug="ml" />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Choose a page' }), { target: { value: 'island' } });
    expect(screen.getByText('No connections yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open page' }).getAttribute('href')).toBe('/wiki/island?s=ml');
    rerender(<Explorer data={buildExploration('b', [], [])} subjectSlug="empty" />);
    expect(screen.queryByRole('link', { name: 'Open page' })).toBeNull();
  });
});
