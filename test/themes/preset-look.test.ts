// DSN-14 (design system section 5): what the merchant chooses in the start form is applied on a preset and stays
// readable there. The form opens on the preset's own colours and fonts; a merchant who touches nothing gets the
// preset exactly, and one who picks a brand colour gets that colour, moved in lightness only as far as reading needs.
import { describe, expect, it } from 'vitest';
import { PALETTES } from '../../src/modules/compat/domain/palettes.ts';
import { contrastRatio, readableOn } from '../../src/modules/themes/domain/colour.ts';
import { lookSettings, presetCard, presetLook } from '../../src/modules/themes/domain/preset-look.ts';
import { STARTER_FONTS } from '../../src/modules/themes/domain/starters.ts';
import { presetThemes } from './presets-kit.ts';

const AA = 4.5;
/** Colours a merchant can type that no designer would: the page's own colour, pure white and black, a mid grey, a neon. */
const HARD = ['#ffffff', '#000000', '#808080', '#f4f3ef', '#14110f', '#00ff00', '#ffff00', '#ff00ff'];
const PAIRS = [...Object.values(PALETTES), ...HARD.flatMap((a) => HARD.map((b) => ({ primary: a, secondary: b })))];

const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('not a colour');
  return value;
};

describe('DSN-14: the merchant’s colours on a preset', () => {
  it('reads on every preset, whatever the two colours are', async () => {
    const failures: string[] = [];
    for (const { preset } of await presetThemes()) {
      const pages = [text(preset.settings['color_background']), text(preset.settings['color_surface'])];
      for (const palette of PAIRS) {
        const out = lookSettings(preset, { palette });
        const primary = text(out['color_primary']);
        const checks: readonly (readonly [string, number])[] = [
          ['on-primary on primary', contrastRatio(text(out['color_on_primary']), primary)],
          ...pages.flatMap((page): (readonly [string, number])[] => [[`primary on ${page}`, contrastRatio(primary, page)], [`accent on ${page}`, contrastRatio(text(out['color_accent']), page)]]),
        ];
        for (const [what, ratio] of checks) if (ratio < AA) failures.push(`${preset.id} ${palette.primary}/${palette.secondary}: ${what} is ${ratio.toFixed(2)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('leaves alone a colour that already reads, and keeps the hue of one it moves', () => {
    expect(readableOn('#0c5a49', ['#f4f3ef', '#ffffff'], AA)).toBe('#0c5a49');
    // A charcoal brand on a dark page becomes a light shade of itself, not another colour: red stays the largest channel of a red.
    const moved = readableOn('#5b1a26', ['#14110f', '#1f1b18'], AA);
    expect(moved).not.toBe('#5b1a26');
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(moved.slice(at, at + 2), 16));
    expect(r).toBeGreaterThan(g ?? 0);
    expect(r).toBeGreaterThan(b ?? 0);
  });

  it('changes nothing when the merchant kept the preset’s colours and fonts', async () => {
    for (const { preset } of await presetThemes()) expect(lookSettings(preset, { fonts: {} })).toEqual({});
  });

  it('applies a font the merchant chose for one language and keeps the preset’s for the other', async () => {
    const [first] = await presetThemes();
    if (first === undefined) throw new Error('no preset');
    expect(lookSettings(first.preset, { fonts: { ar: 'Cairo' } })).toEqual({ font_ar: 'Cairo' });
  });
});

describe('DSN-14: what the start form opens on', () => {
  it('is each preset’s own colours and fonts, carried on its card', async () => {
    for (const { preset } of await presetThemes()) {
      const look = presetLook(preset);
      expect(presetCard(preset).look).toEqual(look);
      expect(look).toEqual({ brand: preset.settings['color_primary'], accent: preset.settings['color_accent'], fontAr: preset.settings['font_ar'], fontEn: preset.settings['font_en'] });
    }
  });

  it('offers only fonts the platform serves', async () => {
    const served: readonly string[] = [...STARTER_FONTS.ar, ...STARTER_FONTS.en];
    for (const { preset } of await presetThemes()) {
      const look = presetLook(preset);
      expect(served).toContain(look?.fontAr);
      expect(served).toContain(look?.fontEn);
    }
  });
});
