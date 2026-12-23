// The page's colour choices («ابدأ مع سنونو») and the countries it offers, as
// the page lists them (`SANONO_PALETTES`, `SANONO_COUNTRIES`). The page sends
// either a palette's id or the two colours the merchant picked; both end as the
// `{ primary, secondary }` a starter takes.
export interface Palette {
  readonly primary: `#${string}`;
  readonly secondary: `#${string}`;
}

export const PALETTES: Readonly<Record<string, Palette>> = {
  'charcoal-saffron': { primary: '#1f1a17', secondary: '#f2b84b' },
  'olive-cream': { primary: '#3c4a2a', secondary: '#efe3c8' },
  'burgundy-gold': { primary: '#5b1a26', secondary: '#d9a441' },
  'navy-orange': { primary: '#163a5f', secondary: '#f08a3c' },
  'forest-mint': { primary: '#1e4d3a', secondary: '#9fd8b5' },
  'plum-blush': { primary: '#4a1d3f', secondary: '#f2a7c3' },
  'terracotta-sand': { primary: '#a4462a', secondary: '#f3dcc0' },
  'teal-coral': { primary: '#0f5e63', secondary: '#ff7f66' },
  'espresso-caramel': { primary: '#3b2418', secondary: '#d08c4f' },
  'midnight-lime': { primary: '#14213d', secondary: '#c6e04f' },
  'crimson-peach': { primary: '#b3122e', secondary: '#fde0c8' },
  'lavender-ink': { primary: '#3d2b6b', secondary: '#c9b6f2' },
};

const HEX = /^#[0-9a-f]{6}$/iu;

function hexOf(value: unknown): Palette['primary'] | undefined {
  if (typeof value !== 'string' || !HEX.test(value.trim())) return undefined;
  return `#${value.trim().slice(1).toLowerCase()}`;
}

function pairOf(value: object, first: string, second: string): Palette | undefined {
  const primary = hexOf(Reflect.get(value, first));
  const secondary = hexOf(Reflect.get(value, second));
  return primary === undefined || secondary === undefined ? undefined : { primary, secondary };
}

/** What the page sends when the merchant kept the theme's own colours (or its own font). */
export const THEME_OWN = 'theme';

/** The palette the page sent: a known id, or two colours (`{brand, accent}` as the page sends them, `{a, b}` as the list writes them, or `{primary, secondary}`). */
export function paletteOf(raw: unknown): Palette | undefined {
  if (typeof raw === 'string') return Object.hasOwn(PALETTES, raw) ? PALETTES[raw] : undefined;
  if (typeof raw !== 'object' || raw === null) return undefined;
  return pairOf(raw, 'brand', 'accent') ?? pairOf(raw, 'a', 'b') ?? pairOf(raw, 'primary', 'secondary');
}

/** The country the merchant sells in: its currency and its dialling code (read by `normalizePhoneFor`). */
export const COUNTRY_CURRENCY: Readonly<Record<string, 'QAR' | 'SAR' | 'AED' | 'KWD' | 'BHD' | 'OMR' | 'EGP'>> = {
  QA: 'QAR',
  SA: 'SAR',
  AE: 'AED',
  KW: 'KWD',
  BH: 'BHD',
  OM: 'OMR',
  EG: 'EGP',
};
