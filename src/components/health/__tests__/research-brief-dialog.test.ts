import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const testLocale = vi.hoisted(() => ({ value: 'en' as 'en' | 'zh-CN' }));

vi.mock('@/components/i18n-provider', async () => {
  const { createI18n } = await import('@/lib/i18n/translator');
  return {
    useI18n: () => ({
      ...createI18n(testLocale.value),
      setLocale: vi.fn(),
      isLocalePending: false,
    }),
  };
});

vi.mock('@/components/ui/button', async () => {
  const ReactModule = await import('react');
  return {
    Button: ({ children, disabled }: React.PropsWithChildren<{ disabled?: boolean }>) =>
      ReactModule.createElement('button', { disabled }, children),
  };
});

import { ResearchBriefDialog, type ResearchBriefDialogProps } from '../research-brief-dialog';

function props(overrides: Partial<ResearchBriefDialogProps> = {}): ResearchBriefDialogProps {
  return {
    brief: '重点讲 Tokio 与 async-std 的调度模型差异。',
    onBriefChange: vi.fn(),
    generating: false,
    generationError: null,
    webSearch: false,
    onWebSearchChange: vi.fn(),
    webSearchConfigured: true,
    confirming: false,
    onConfirm: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

describe('ResearchBriefDialog', () => {
  beforeEach(() => {
    testLocale.value = 'en';
  });

  it('标题下不展示主题预览；可编辑简报、默认不勾联网；确认文案随勾选切换为「联网研究」', () => {
    // 主题文本（finding 场景下是整段 description）即使被传入也不再渲染到标题下方
    const withTopic = { ...props(), topic: 'Rust async runtimes' } as ResearchBriefDialogProps;
    const html = renderToStaticMarkup(React.createElement(ResearchBriefDialog, withTopic));
    expect(html).not.toContain('Rust async runtimes');
    expect(html).toContain('重点讲 Tokio');
    expect(html).toContain('<textarea');
    expect(html).toMatch(/type="checkbox"(?![^>]*checked)/);
    expect(html).toContain('Ingest from brief');
    expect(html).not.toContain('Research on the web');

    const web = renderToStaticMarkup(React.createElement(ResearchBriefDialog, props({ webSearch: true })));
    expect(web).toMatch(/type="checkbox"[^>]*checked=""/);
    expect(web).toContain('Research on the web');
  });

  it('生成中显示提示且确认禁用；生成失败保留空文本框可手写，确认在有文本时可用', () => {
    const generating = renderToStaticMarkup(React.createElement(ResearchBriefDialog, props({ generating: true, brief: '' })));
    expect(generating).toContain('Generating brief');
    expect(generating).toMatch(/<button disabled="">[^<]*Ingest from brief/);

    const failed = renderToStaticMarkup(React.createElement(ResearchBriefDialog, props({
      generationError: 'brief-generation-failed',
      brief: '',
    })));
    expect(failed).toContain('could not be generated');
    expect(failed).toContain('<textarea');
    expect(failed).toMatch(/<button disabled="">[^<]*Ingest from brief/);

    const handwritten = renderToStaticMarkup(React.createElement(ResearchBriefDialog, props({
      generationError: 'brief-generation-failed',
      brief: '我自己写的简报',
    })));
    expect(handwritten).not.toMatch(/<button disabled="">[^<]*Ingest from brief/);
  });

  it('web search 未配置：勾选框禁用并提示去设置；配置状态未知时不禁用', () => {
    const notConfigured = renderToStaticMarkup(React.createElement(ResearchBriefDialog, props({ webSearchConfigured: false })));
    expect(notConfigured).toMatch(/type="checkbox"[^>]*disabled=""/);
    expect(notConfigured).toContain('Web search is not configured');

    const unknown = renderToStaticMarkup(React.createElement(ResearchBriefDialog, props({ webSearchConfigured: null })));
    expect(unknown).not.toMatch(/type="checkbox"[^>]*disabled=""/);
  });

  it('简体中文文案', () => {
    testLocale.value = 'zh-CN';
    const html = renderToStaticMarkup(React.createElement(ResearchBriefDialog, props({ webSearchConfigured: false })));
    expect(html).toContain('研究提示词');
    expect(html).toContain('联网搜索');
    expect(html).toContain('按提示词采集');
    expect(html).toContain('尚未配置联网搜索');
  });
  it('allowWebSearch=false：不渲染联网勾选框与提示，确认文案固定为「按提示词采集」', () => {
    const html = renderToStaticMarkup(
      React.createElement(ResearchBriefDialog, props({ allowWebSearch: false, webSearch: true })),
    );
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('Web search');
    expect(html).toContain('Ingest from brief');
    expect(html).not.toContain('Research on the web');
  });

  it('confirmError 非空：以 alert 渲染错误文案', () => {
    const html = renderToStaticMarkup(
      React.createElement(ResearchBriefDialog, props({ confirmError: 'Submission failed (400)' })),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('Submission failed (400)');
  });


  it('onRegenerate：不传不渲染「重新生成」；传了渲染，生成中 / 确认中禁用', () => {
    testLocale.value = 'zh-CN';
    const render = (overrides: Partial<ResearchBriefDialogProps>) =>
      renderToStaticMarkup(React.createElement(ResearchBriefDialog, props(overrides)));
    expect(render({})).not.toContain('重新生成');
    const idle = render({ onRegenerate: vi.fn() });
    expect(idle).toMatch(/<button[^>]*>[^<]*(<svg[\s\S]*?<\/svg>)?重新生成<\/button>/);
    expect(idle).not.toMatch(/<button[^>]*disabled=""[^>]*>[^<]*(<svg[\s\S]*?<\/svg>)?重新生成/);
    for (const busy of [{ generating: true }, { confirming: true }]) {
      expect(render({ onRegenerate: vi.fn(), ...busy }))
        .toMatch(/<button[^>]*disabled=""[^>]*>[^<]*(<svg[\s\S]*?<\/svg>)?重新生成/);
    }
  });
});
