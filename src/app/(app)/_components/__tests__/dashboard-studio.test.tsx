// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { DashboardIngestHero } from '../dashboard-ingest-hero';
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/hooks/use-shortcuts', () => ({ useShortcuts: () => ({}) }));
vi.mock('@/components/subjects/use-subject-directory', () => ({ useSubjectDirectory: () => ({ name: 'Demo' }) }));
const state = vi.hoisted(() => ({ disconnected: false, legacy: false }));
vi.mock('@/hooks/use-tracked-ingest', () => ({
  useTrackedIngest: () => ({
    disconnected: state.disconnected,
    jobId: 'j',
    status: 'streaming',
    phase: state.legacy ? 5 : 2,
    progress: { written: 0, total: 3 },
    events: state.legacy
      ? [
          { type: 'ingest:planning', data: {} },
          { type: 'ingest:committing', data: {} },
        ]
      : [
          { type: 'ingest:planning', data: { data: { augment: false } } },
          { type: 'agent:run-started', data: { data: { skillId: 'ingest-writer', label: 'a' } } },
        ],
  }),
}));
afterEach(cleanup);
it('首页在开始写作时不提前计数，未启用增强时只计四段', () => {
  render(<DashboardIngestHero />);
  expect(screen.getByText('0/3 drafts')).toBeTruthy();
  expect(screen.getByText(/3\/4/)).toBeTruthy();
});

it('首页明确区分断线与实时进展', () => {
  state.disconnected = true;
  try {
    render(<DashboardIngestHero />);
    expect(screen.getByText(/Live connection lost/)).toBeTruthy();
    expect(screen.queryByText(/3\/4/)).toBeNull();
  } finally {
    state.disconnected = false;
  }
});

it('历史阶段缺少增强标志时，首页不把没有证据的步骤记入已完成数', () => {
  state.legacy = true;
  try {
    render(<DashboardIngestHero />);
    expect(screen.getByText(/4\/4/)).toBeTruthy();
  } finally {
    state.legacy = false;
  }
});

it('首页运行与断线态都保留新建并行采集入口', () => {
  render(<DashboardIngestHero />);
  expect(screen.getByRole('link', { name: /New ingest/ }).getAttribute('href')).toBe('/ingest');
  cleanup();
  state.disconnected = true;
  try {
    render(<DashboardIngestHero />);
    expect(screen.getByRole('link', { name: /New ingest/ }).getAttribute('href')).toBe('/ingest');
  } finally {
    state.disconnected = false;
  }
});
