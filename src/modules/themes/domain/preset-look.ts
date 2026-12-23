// A merchant's own colours and fonts on top of a preset (design system section 5). A preset is a designed look, so
// the start form opens on the preset's own colours and fonts; what the merchant changes there is applied, never
// dropped. A brand colour is not always readable on a preset's page (a charcoal brand on a dark preset), so each
// colour keeps its hue and moves in lightness by the least that makes it read: the result always passes the same
// contrast pairs a shipped preset must pass (`checkPreset`).
import { contrastRatio, isHexColour, readableOn } from './colour.ts';
import type { Preset } from './presets.ts';
import type { StarterSummary } from './starters.ts';

const AA = 4.5;
const INKS = ['#ffffff', '#161616', '#000000'] as const;

/** What the merchant chose in the start form; an absent part keeps the preset's own. */
export interface LookChoices {
  readonly palette?: { readonly primary: string; readonly secondary: string };
  readonly fonts?: { readonly ar?: string; readonly en?: string };
}

/** The text colour that reads best on `background`: white, near-black, or black when neither reaches AA. */
export function inkOn(background: string): string {
  return INKS.find((ink) => contrastRatio(ink, background) >= AA) ?? '#000000';
}

/** The colours and fonts of a preset as the start form shows them before the merchant touches anything. */
export function presetLook(preset: Preset): { readonly brand: string; readonly accent: string; readonly fontAr: string; readonly fontEn: string } | undefined {
  const { color_primary: brand, color_accent: accent, font_ar: fontAr, font_en: fontEn } = preset.settings;
  if (typeof brand !== 'string' || typeof accent !== 'string' || typeof fontAr !== 'string' || typeof fontEn !== 'string') return undefined;
  return { brand, accent, fontAr, fontEn };
}

/** Setting id -> value for the merchant's choices on this preset; empty when the merchant kept the preset's look. */
export function lookSettings(preset: Preset, choices: LookChoices): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  const { color_background: background, color_surface: surface } = preset.settings;
  if (choices.palette !== undefined && typeof background === 'string' && typeof surface === 'string' && isHexColour(background) && isHexColour(surface)) {
    const pages = [background, surface];
    // The brand colour is a button's fill and the small text of an eyebrow: both must read on the page and on a card.
    const primary = readableOn(choices.palette.primary, pages, AA);
    out['color_primary'] = primary;
    out['color_on_primary'] = inkOn(primary);
    // The second colour is the sale price and the stars: text on the page and on a card.
    out['color_accent'] = readableOn(choices.palette.secondary, pages, AA);
  }
  if (choices.fonts?.ar !== undefined) out['font_ar'] = choices.fonts.ar;
  if (choices.fonts?.en !== undefined) out['font_en'] = choices.fonts.en;
  return out;
}

/** What the catalogue shows of a preset: the same shape as a ready theme's card, with the look the start form opens on. */
export function presetCard(preset: Preset): StarterSummary {
  const look = presetLook(preset);
  return {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    category: preset.category,
    previewPath: `/example-previews/${preset.id}/1/shot-ar.webp`,
    priceUnits: 0,
    ...(look === undefined ? {} : { look }),
  };
}
