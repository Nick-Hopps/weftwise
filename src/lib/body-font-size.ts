import {
  BodyFontSizeSchema,
  ReadingLineHeightSchema,
  ReadingWidthSchema,
  type ReadingPreferences,
} from './contracts';

export const BODY_FONT_SIZE_CSS_VARIABLE = '--wiki-body-font-size';

export function bodyFontSizeCssValue(value: number): string {
  return `${BodyFontSizeSchema.parse(value)}px`;
}

export function applyBodyFontSize(element: Pick<HTMLElement, 'style'>, value: number): void {
  element.style.setProperty(BODY_FONT_SIZE_CSS_VARIABLE, bodyFontSizeCssValue(value));
}

export function readingCssValues(prefs: ReadingPreferences) {
  return {
    [BODY_FONT_SIZE_CSS_VARIABLE]: bodyFontSizeCssValue(prefs.bodyFontSize),
    '--wiki-line-height': String(ReadingLineHeightSchema.parse(prefs.readingLineHeight)),
    '--wiki-reading-width': ReadingWidthSchema.parse(prefs.readingWidth) + 'px',
  };
}

export function applyReadingPreferences(element: HTMLElement, prefs: ReadingPreferences) {
  const values = readingCssValues(prefs);
  element.dataset.readingFont = prefs.readingFont;
  for (const [name, value] of Object.entries(values)) element.style.setProperty(name, value);
}
