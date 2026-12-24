import { describe, expect, it } from 'vitest';
import { createMermaidConfig } from '@/components/wiki/mermaid-theme';

describe('createMermaidConfig', () => {
  it('uses compact curved flowcharts and a restrained light palette', () => {
    const config = createMermaidConfig(false);
    expect(config.theme).toBe('base');
    expect(config.flowchart).toMatchObject({
      curve: 'monotoneX',
      nodeSpacing: 34,
      rankSpacing: 54,
      padding: 10,
    });
    expect(config.themeVariables).toMatchObject({
      primaryColor: '#fffefa',
      lineColor: '#8a867c',
      secondaryColor: '#eaeaf9',
      secondaryTextColor: '#4346a1',
      secondaryBorderColor: '#c7ccf6',
    });
  });

  it('switches generated SVG colors for dark mode', () => {
    const light = createMermaidConfig(false);
    const dark = createMermaidConfig(true);
    expect(dark.themeVariables?.primaryColor).toBe('#242321');
    expect(dark.themeVariables?.primaryTextColor).toBe('#e8e6e1');
    expect(dark.themeVariables?.secondaryColor).toBe('#2a345a');
    expect(dark.themeVariables?.secondaryTextColor).toBe('#c7ccf6');
    expect(dark.themeVariables?.secondaryBorderColor).toBe('#a7aaff');
    expect(dark.themeVariables?.primaryColor).not.toBe(light.themeVariables?.primaryColor);
  });
});
