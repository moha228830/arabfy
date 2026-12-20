// What a store lends the checkout host's pages (spec 11.6): one accent colour and one font, read as DATA from the
// settings of its published theme and let through only when they are exactly a `#rrggbb` colour and one of the
// listed fonts. Nothing else of a theme's settings, and no file of a theme, ever reaches these pages.

export type PageFont = 'sans' | 'serif';

export interface PageStyle {
  readonly accent: string | undefined;
  readonly font: PageFont | undefined;
}

export const NO_STYLE: PageStyle = { accent: undefined, font: undefined };

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/u;

/** The style named by the text of `config/settings_data.json`; none when it is missing, not JSON, or not as expected. */
export function pageStyleOf(settingsData: string | undefined): PageStyle {
  if (settingsData === undefined) return NO_STYLE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(settingsData);
  } catch {
    return NO_STYLE;
  }
  const current: unknown = typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'current') : undefined;
  if (typeof current !== 'object' || current === null) return NO_STYLE;
  const colour: unknown = Reflect.get(current, 'color_primary');
  const font: unknown = Reflect.get(current, 'font_body');
  return {
    accent: typeof colour === 'string' && HEX_COLOUR.test(colour) ? colour.toLowerCase() : undefined,
    font: font === 'serif' || font === 'sans' ? font : undefined,
  };
}

/** The colour of text on the accent: white, or the page's dark when the accent is light (WCAG relative luminance). */
export function onAccent(accent: string): string {
  const channel = (at: number): number => {
    const v = Number.parseInt(accent.slice(at, at + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.4 ? '#1b1b1b' : '#ffffff';
}
