import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const globalsCss = readFileSync(
  new URL('../../../app/globals.css', import.meta.url),
  'utf8',
);

function cssBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = globalsCss.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm'));
  if (!match) throw new Error(`Missing CSS block: ${selector}`);
  return match[1];
}

function declaration(block: string, token: string): string {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = block.match(new RegExp(`${escaped}:\\s*([^;]+);`));
  if (!match) throw new Error(`Missing CSS declaration: ${token}`);
  return match[1].trim().replace(/\s+/g, ' ');
}

function relativeLuminance(rgb: string) {
  const [r, g, b] = rgb.split(' ').map((value) => Number(value) / 255)
    .map((x) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg: string, bg: string) {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe('theme token semantic contract', () => {
  const root = cssBlock(':root');
  const dark = cssBlock('.dark');

  it('uses warp indigo for light-theme actions, focus, selection, and active graph state', () => {
    expect(declaration(root, '--color-border-accent')).toBe('var(--base-warp-500)');
    expect(declaration(root, '--color-accent-primary')).toBe('var(--base-warp-500)');
    expect(declaration(root, '--color-accent-primary-hover')).toBe('var(--base-warp-600)');
    expect(declaration(root, '--color-accent-primary-active')).toBe('var(--base-warp-700)');
    expect(declaration(root, '--color-accent-subtle')).toBe('var(--base-warp-50)');
    expect(declaration(root, '--color-accent-strong-fg')).toBe('var(--base-warp-700)');
    expect(declaration(root, '--color-input-border-focus')).toBe('var(--base-warp-500)');
    expect(declaration(root, '--color-focus-ring')).toBe('var(--base-warp-500)');
    expect(declaration(root, '--color-selection-bg')).toBe('var(--base-warp-100)');
    expect(declaration(root, '--color-graph-active')).toBe('var(--base-warp-500)');
  });

  it('uses warp indigo for dark-theme actions and interaction feedback', () => {
    expect(declaration(dark, '--color-border-accent')).toBe('var(--base-warp-400)');
    expect(declaration(dark, '--color-accent-primary')).toBe('var(--base-warp-400)');
    expect(declaration(dark, '--color-accent-primary-hover')).toBe('var(--base-warp-200)');
    expect(declaration(dark, '--color-accent-primary-active')).toBe('var(--base-warp-500)');
    expect(declaration(dark, '--color-accent-subtle')).toBe('var(--base-warp-900)');
    expect(declaration(root, '--base-warp-900')).toBe('42 52 90');
    expect(declaration(dark, '--color-accent-strong-fg')).toBe('var(--base-warp-200)');
    expect(declaration(dark, '--color-input-border-focus')).toBe('var(--base-warp-400)');
    expect(declaration(dark, '--color-focus-ring')).toBe('var(--base-warp-400)');
    expect(declaration(dark, '--color-selection-bg')).toBe('var(--color-accent-subtle)');
    expect(declaration(dark, '--color-graph-active')).toBe('var(--base-warp-400)');
  });

  it('明暗纸签与选中结果的次级文字保留足够对比度', () => {
    for (const theme of [root, dark]) {
      const color = (token: string) => {
        const value = declaration(theme, token);
        const base = /^var\((--[\w-]+)\)$/.exec(value);
        return base ? declaration(root, base[1]) : value;
      };
      expect(contrast(color('--paper-ink'), color('--paper-tag'))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('--color-fg-tertiary'), color('--color-accent-subtle'))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('桌面浅底与暖墨模式的导航、控件和文字保持可读', () => {
    for (const theme of [root, dark]) {
      const color = (key: string) => {
        const value = declaration(theme, key);
        const ref = /^var\((--[\w-]+)\)$/.exec(value);
        return ref ? declaration(root, ref[1]) : value;
      };
      expect(contrast(color('--color-fg-secondary'), color('--color-bg-sidebar'))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('--color-fg-tertiary'), color('--color-bg-sidebar'))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('--color-accent-primary'), color('--color-accent-fg'))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(color('--color-prose-body'), color('--paper-face'))).toBeGreaterThanOrEqual(7);
    }
  });

  it('keeps brand weft and danger red independent from normal interaction colors', () => {
    expect(declaration(root, '--brand-weft')).toBe('217 72 47');
    expect(declaration(dark, '--brand-weft')).toBe('255 107 77');
    expect(declaration(root, '--color-danger-fg')).toBe('var(--base-danger-600)');
    expect(declaration(root, '--color-danger-bg')).toBe('var(--base-danger-50)');
    expect(declaration(root, '--color-danger-border')).toBe('var(--base-danger-500)');
  });
});
