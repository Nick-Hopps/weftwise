import type { MermaidConfig } from 'mermaid';

/* secondary 家族 = 品牌经线靛（warp），与全局 --base-warp-* 对齐。 */
const LIGHT_THEME = {
  background: '#fffefa',
  primaryColor: '#fffefa',
  primaryTextColor: '#23221d',
  primaryBorderColor: '#e4e0d7',
  secondaryColor: '#eef0fb',
  secondaryTextColor: '#3d43ab',
  secondaryBorderColor: '#93a3cf',
  tertiaryColor: '#f8f5ee',
  tertiaryTextColor: '#65635a',
  tertiaryBorderColor: '#e8e4da',
  lineColor: '#8a867c',
  textColor: '#23221d',
  edgeLabelBackground: '#fffefa',
  clusterBkg: '#f8f5ee',
  clusterBorder: '#e8e4da',
  noteBkgColor: '#f8f5ee',
  noteBorderColor: '#e4e0d7',
} as const;

const DARK_THEME = {
  background: '#1c1b19',
  primaryColor: '#242321',
  primaryTextColor: '#e8e6e1',
  primaryBorderColor: '#3c3a34',
  secondaryColor: '#26304a',
  secondaryTextColor: '#c6d2ec',
  secondaryBorderColor: '#6f84b8',
  tertiaryColor: '#22211f',
  tertiaryTextColor: '#d8d4cb',
  tertiaryBorderColor: '#3c3a34',
  lineColor: '#989386',
  textColor: '#e8e6e1',
  edgeLabelBackground: '#1c1b19',
  clusterBkg: '#22211f',
  clusterBorder: '#3c3a34',
  noteBkgColor: '#22211f',
  noteBorderColor: '#3c3a34',
} as const;

export function createMermaidConfig(darkMode: boolean): MermaidConfig {
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    theme: 'base',
    fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
    themeVariables: {
      ...(darkMode ? DARK_THEME : LIGHT_THEME),
      fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
      fontSize: '14px',
    },
    flowchart: {
      curve: 'monotoneX',
      nodeSpacing: 34,
      rankSpacing: 54,
      padding: 10,
      useMaxWidth: true,
    },
  };
}
