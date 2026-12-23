// What a merchant's choices may do to a theme (spec 12.1): they become values of
// named settings in `config/settings_data.json`, through this fixed list, and
// reach nothing else. No choice is ever written into a template, a stylesheet
// or a script. The settings are shown escaped by the engine.
import { contrastOfLuminance, luminanceOf } from './colour.ts';
import { STARTER_FONTS, type HexColour, type StarterChoices } from './starters.ts';

const HEX = /^#[0-9a-f]{6}$/u;
const PHONE = /^\+[1-9]\d{6,14}$/u;
const MEDIA_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const NAME_MAX = 80;
const HOURS_MAX = 200;

/** Text colours the theme puts on the brand colour: white or near-black, whichever reads better. */
const LIGHT = '#ffffff';
const DARK = '#161616';

export function onColour(background: HexColour): typeof LIGHT | typeof DARK {
  const l = luminanceOf(background);
  return contrastOfLuminance(1, l) >= contrastOfLuminance(luminanceOf(DARK), l) ? LIGHT : DARK;
}

/** Markup brackets and control characters: never part of a name or of opening hours. */
function isForbidden(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return ch === '<' || ch === '>' || code < 32 || code === 127;
}

function textProblem(label: string, value: string | undefined, max: number, required: boolean): string[] {
  if (value === undefined) return required ? [`${label} is required`] : [];
  if (required && value.trim() === '') return [`${label} is required`];
  if (value.length > max) return [`${label} is longer than ${String(max)} characters`];
  return value.split('').some(isForbidden) ? [`${label} has markup or control characters`] : [];
}

/** What is wrong with the choices, in English, for the log; empty when they are fine. */
export function checkChoices(choices: StarterChoices): string[] {
  const out: string[] = [];
  for (const [label, value] of [['palette.primary', choices.palette?.primary], ['palette.secondary', choices.palette?.secondary]] as const) {
    if (value !== undefined && !HEX.test(value)) out.push(`${label} is not a lower-case #rrggbb colour`);
  }
  if (choices.fonts.ar !== undefined && !(STARTER_FONTS.ar as readonly string[]).includes(choices.fonts.ar)) out.push('fonts.ar is not on the platform list');
  if (choices.fonts.en !== undefined && !(STARTER_FONTS.en as readonly string[]).includes(choices.fonts.en)) out.push('fonts.en is not on the platform list');
  if (choices.defaultLanguage !== 'ar' && choices.defaultLanguage !== 'en') out.push('defaultLanguage is not ar or en');
  out.push(...textProblem('storeName.ar', choices.storeName.ar, NAME_MAX, true));
  out.push(...textProblem('storeName.en', choices.storeName.en, NAME_MAX, false));
  if (choices.hours !== undefined) {
    out.push(...textProblem('hours.ar', choices.hours.ar, HOURS_MAX, false));
    out.push(...textProblem('hours.en', choices.hours.en, HOURS_MAX, false));
  }
  if (choices.whatsapp !== undefined && !PHONE.test(choices.whatsapp)) out.push('whatsapp is not an international number');
  if (choices.logoMediaId !== undefined && !MEDIA_ID.test(choices.logoMediaId)) out.push('logoMediaId is not a media id');
  return out;
}

/**
 * The only way a choice reaches a theme: setting id -> value. The store's name and logo are NOT
 * copied here: they live in the store profile (shop.name, shop.logo), so a later change in the panel shows; a theme's
 * brand_name_* and logo settings stay empty unless the merchant sets an explicit override. Absent choices
 * produce no entry, so the theme keeps its own default for them. The caller
 * has run `checkChoices`.
 */
export function settingsFor(choices: StarterChoices): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  if (choices.palette !== undefined) {
    out['color_primary'] = choices.palette.primary;
    out['color_on_primary'] = onColour(choices.palette.primary);
    out['color_accent'] = choices.palette.secondary;
  }
  const set = (id: string, value: string | undefined): void => {
    if (value !== undefined && value.trim() !== '') out[id] = value.trim();
  };
  set('font_ar', choices.fonts.ar);
  set('font_en', choices.fonts.en);
  set('hours_ar', choices.hours?.ar);
  set('hours_en', choices.hours?.en);
  set('whatsapp_number', choices.whatsapp);
  return out;
}
