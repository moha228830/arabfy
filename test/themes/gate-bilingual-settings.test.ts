// EDT-15: the language check (b10) judges the theme's own words, never what a merchant typed in a setting.
// A setting is one value for both languages (or one per language), and every page is drawn in both, so an
// Arabic heading in the English page is the merchant's choice, not a defect of the theme. Text written in the
// theme's files and locale files stays checked exactly as before.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { readThemeDirectory } from '../../src/modules/themes/infra/gate/theme-directory.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { baseTheme, codesOf, edit, failedWithoutBrowser, noBrowser, outcomeOf, prependTo, replaceIn } from './fixtures/gate/helpers.ts';

let pool: RenderPool;
let base: GateInput;
beforeAll(async () => {
  pool = createRenderPool({ size: 2 });
  await pool.ready();
  base = await baseTheme();
}, 60_000);
afterAll(async () => {
  await pool.close();
});

const gate = (theme: GateInput) => runGate(theme, createGateDeps({ renderer: pool, browser: noBrowser }));

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
/** A JSON file of the theme as an object; the fixture fails loudly when it is not one. */
function objectOf(theme: GateInput, path: string): Json {
  const parsed: unknown = JSON.parse(theme.files[path] ?? 'null');
  if (!isJson(parsed)) throw new Error(`fixture: ${path} is not an object`);
  return parsed;
}
const childOf = (parent: Json, key: string): Json => {
  const child = parent[key];
  return isJson(child) ? child : {};
};

/** The index template with the hero's settings replaced. */
function withHero(theme: GateInput, settings: Json): GateInput {
  const index = objectOf(theme, 'templates/index.json');
  const sections = childOf(index, 'sections');
  const id = Object.keys(sections).find((key) => childOf(sections, key)['type'] === 'hero');
  if (id === undefined) throw new Error('fixture: the base theme has no hero on its home page');
  const next = { ...index, sections: { ...sections, [id]: { ...childOf(sections, id), settings } } };
  return edit(theme, { set: { 'templates/index.json': JSON.stringify(next) } });
}

describe('EDT-15: b10 and merchant text in settings', () => {
  const CASES: readonly (readonly [string, Json])[] = [
    ['an Arabic string, drawn in the English page too', { heading: 'أهلا بكم في متجرنا', text: 'نص عربي', button_label: 'تسوق الآن' }],
    ['an English string, drawn in the Arabic page too', { heading: 'Welcome to our shop', text: 'Plain English words', button_label: 'Shop now' }],
    ['a value for each language', { heading: { ar: 'أهلا بكم', en: 'Welcome' }, text: { ar: 'نص', en: 'Words' }, button_label: { ar: 'تسوق', en: 'Shop' } }],
    ['a value for one language only', { heading: { ar: 'أهلا بكم' } }],
    ['mixed languages in one value', { heading: 'متجر Sawiha الجديد' }],
  ];
  for (const [name, settings] of CASES) {
    it(`passes ${name}`, async () => {
      const result = await gate(withHero(base, settings));
      expect(codesOf(result, 'b10')).toEqual([]);
      expect(outcomeOf(result, 'b10')).toBe('pass');
      expect(failedWithoutBrowser(result)).toEqual([]);
    });
  }

  it('also passes merchant text in a theme-wide setting and in a static section of settings_data.json', async () => {
    const data = objectOf(base, 'config/settings_data.json');
    const current = childOf(data, 'current');
    const sections = childOf(current, 'sections');
    const footer = childOf(sections, 'footer');
    const next = {
      ...data,
      current: { ...current, brand_name_ar: 'علامة', brand_name_en: 'Brand', sections: { ...sections, footer: { ...footer, settings: { ...childOf(footer, 'settings'), tagline: 'شعار عربي طويل' } } } },
    };
    const result = await gate(edit(base, { set: { 'config/settings_data.json': JSON.stringify(next) } }));
    expect(codesOf(result, 'b10')).toEqual([]);
  });

  it('still refuses Arabic written in a template of the theme, with merchant text beside it', async () => {
    const theme = prependTo(withHero(base, { heading: 'أهلا بكم' }), 'sections/hero.liquid', '<p>أهلا بكم في متجرنا الجميل</p>');
    expect(codesOf(await gate(theme), 'b10')).toContain('b10.arabic_in_english');
  });

  it('still refuses English written in a template of the theme, with merchant text beside it', async () => {
    const theme = prependTo(withHero(base, { heading: 'Welcome to our shop' }), 'sections/hero.liquid', '<p>Welcome to our beautiful shop</p>');
    expect(codesOf(await gate(theme), 'b10')).toContain('b10.english_in_arabic');
  });

  it('still refuses a wrong-language value in a locale file', async () => {
    const result = await gate(replaceIn(base, 'locales/ar.json', '"home": "الرئيسية"', '"home": "Home page"'));
    expect(codesOf(result, 'b10')).toContain('b10.english_in_arabic');
  });
});

describe('EDT-15: the shipped themes accept per-language values', () => {
  for (const name of ['base', 'boutique', 'restaurant']) {
    it(`${name}: the home page's sections take {ar, en} in every text setting and pass the whole gate but the browser`, async () => {
      const theme = await readThemeDirectory(fileURLToPath(new URL(`../../themes/${name}/`, import.meta.url)));
      const index = objectOf(theme, 'templates/index.json');
      const sections = childOf(index, 'sections');
      const schemaOf = (type: string): readonly unknown[] => {
        const match = /\{%-?\s*schema\s*-?%\}([\s\S]*?)\{%-?\s*endschema\s*-?%\}/u.exec(theme.files[`sections/${type}.liquid`] ?? '');
        const schema: unknown = JSON.parse(match?.[1] ?? '{}');
        const defs = isJson(schema) ? schema['settings'] : undefined;
        return Array.isArray(defs) ? defs : [];
      };
      let written = 0;
      const next: Json = {};
      for (const id of Object.keys(sections)) {
        const section = childOf(sections, id);
        const settings: Json = { ...childOf(section, 'settings') };
        for (const def of schemaOf(String(section['type']))) {
          if (isJson(def) && ['text', 'textarea', 'richtext'].includes(String(def['type']))) {
            settings[String(def['id'])] = { ar: 'قيمة عربية', en: 'An English value' };
            written += 1;
          }
        }
        next[id] = { ...section, settings };
      }
      expect(written).toBeGreaterThan(0);
      const result = await gate(edit(theme, { set: { 'templates/index.json': JSON.stringify({ ...index, sections: next }) } }));
      expect(failedWithoutBrowser(result)).toEqual([]);
    });
  }
});
