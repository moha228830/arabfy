// DSN-2 (spec 11.8, docs/spec/design-system.md section 4): every section of the base theme's library has a schema with Arabic
// and English names for itself and every setting, has presets, takes its words as `{ar,en}`, and draws nothing at all when it
// has nothing to show. The list of sections is the folder, so a section added tomorrow is covered the day it lands.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Locale } from '../../src/modules/themes/domain/contract.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import { PRODUCT_SEEDS } from '../../src/modules/themes/infra/data/sample-products.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest } from '../support/fake-storefront.ts';
import { baseThemeFiles } from './storefront-kit.ts';

const ROOT = fileURLToPath(new URL('../../themes/base/', import.meta.url));
/** Pages and chrome, not library sections. */
const STRUCTURAL = /^(main-|header$|footer$)/u;
/** Sections that, by design, say a translated line of their own when the merchant wrote nothing (a welcome, a contact form). */
const SPEAKS_BY_DEFAULT = new Set(['hero', 'contact-form']);
const MARK = (language: string, id: string): string => `${language.toUpperCase()}X${id.replace(/\W/gu, '')}`;
const FIRST_PRODUCT = PRODUCT_SEEDS.find((p) => p.status === 'active')?.handle ?? 'missing';

const SettingSchema = z.looseObject({
  type: z.string(),
  id: z.string().optional(),
  label: z.unknown().optional(),
  default: z.unknown().optional(),
  min: z.number().optional(),
  options: z.array(z.looseObject({ value: z.string(), label: z.unknown().optional() })).optional(),
});
const SchemaOf = z.looseObject({
  name: z.unknown().optional(),
  settings: z.array(SettingSchema).optional(),
  blocks: z.array(z.looseObject({ type: z.string(), name: z.unknown().optional(), settings: z.array(SettingSchema).optional() })).optional(),
  presets: z.array(z.looseObject({ name: z.unknown().optional() })).optional(),
});
type Setting = z.infer<typeof SettingSchema>;
type Schema = z.infer<typeof SchemaOf>;
const Words = z.object({ ar: z.string().trim().min(1), en: z.string().trim().min(1) });

const names: string[] = [];
const schemas = new Map<string, Schema>();
let theme: ThemeSource;
let rich: RenderPool;
let empty: RenderPool;

beforeAll(async () => {
  for (const file of await readdir(join(ROOT, 'sections'))) {
    const name = file.replace(/\.liquid$/u, '');
    if (!file.endsWith('.liquid') || STRUCTURAL.test(name)) continue;
    names.push(name);
    const text = await readFile(join(ROOT, 'sections', file), 'utf8');
    schemas.set(name, SchemaOf.parse(JSON.parse(/\{% schema %\}([\s\S]*?)\{% endschema %\}/u.exec(text)?.[1] ?? '{}')));
  }
  theme = await baseThemeFiles();
  rich = createRenderPool({ size: 1 });
  empty = createRenderPool({ size: 1, dataModule: new URL('./library-data.ts', import.meta.url) });
  await Promise.all([rich.ready(), empty.ready()]);
}, 60_000);
afterAll(async () => {
  await Promise.all([rich?.close(), empty?.close()]);
});

const bilingual = (value: unknown): boolean => Words.safeParse(value).success;

function allSettings(schema: Schema): Setting[] {
  return [...(schema.settings ?? []), ...(schema.blocks ?? []).flatMap((block) => block.settings ?? [])];
}

function valueFor(setting: Setting, language: Locale | 'both'): unknown {
  const id = setting.id ?? 'x';
  switch (setting.type) {
    case 'text': case 'textarea': case 'richtext':
      if (id === 'ends') return '2099-01-01 00:00';
      return language === 'both' ? { ar: MARK('ar', id), en: MARK('en', id) } : MARK(language, id);
    case 'image_picker': return { src: '/sample-media/oud.png', alt: '', width: 800, height: 600 };
    case 'url': return '/collections/all';
    case 'product': return FIRST_PRODUCT;
    case 'collection': return 'perfumes';
    case 'select': return setting.default ?? setting.options?.[0]?.value;
    case 'range': case 'number': return setting.default ?? setting.min ?? 1;
    case 'checkbox': return true;
    default: return setting.default;
  }
}

/** A theme whose home page is this one section, filled with `{ar,en}` text in every text setting and two blocks of each type. */
function filledTheme(name: string, schema: Schema): ThemeSource {
  const settings: Record<string, unknown> = {};
  for (const setting of schema.settings ?? []) if (setting.id !== undefined) settings[setting.id] = valueFor(setting, 'both');
  const blocks: Record<string, unknown> = {};
  const order: string[] = [];
  for (const block of schema.blocks ?? []) {
    for (const n of [1, 2]) {
      const values: Record<string, unknown> = {};
      for (const setting of block.settings ?? []) if (setting.id !== undefined) values[setting.id] = valueFor(setting, 'both');
      blocks[`${block.type}${String(n)}`] = { type: block.type, settings: values };
      order.push(`${block.type}${String(n)}`);
    }
  }
  return { ...theme, 'templates/index.json': JSON.stringify({ sections: { main: { type: name, settings, blocks, block_order: order } }, order: ['main'] }) };
}

const emptyTheme = (name: string): ThemeSource => ({ ...theme, 'templates/index.json': JSON.stringify({ sections: { main: { type: name, settings: {}, blocks: {} } }, order: ['main'] }) });

function mainOf(html: string): string {
  return /<main id="main"[^>]*>([\s\S]*?)<\/main>/u.exec(html)?.[1] ?? '';
}

describe('the section library (DSN-2)', () => {
  it('finds the library in the folder', () => {
    for (const expected of ['hero', 'hero-slider', 'featured-product', 'editorial-split', 'lookbook', 'testimonials', 'rich-text', 'brand-story', 'logo-list', 'newsletter', 'map-hours', 'menu-list', 'countdown-banner', 'instagram-grid']) expect(names).toContain(expected);
  });

  it('draws every section with its own schema, bilingual names and presets', () => {
    for (const name of names) {
      const schema = schemas.get(name) ?? {};
      expect(bilingual(schema.name), `${name}: section name`).toBe(true);
      expect(schema.presets?.length ?? 0, `${name}: presets`).toBeGreaterThan(0);
      for (const preset of schema.presets ?? []) expect(bilingual(preset.name), `${name}: preset name`).toBe(true);
      for (const block of schema.blocks ?? []) expect(bilingual(block.name), `${name}: block ${block.type}`).toBe(true);
      for (const setting of allSettings(schema)) {
        expect(bilingual(setting.label), `${name}: label of ${setting.id ?? '?'}`).toBe(true);
        for (const option of setting.options ?? []) expect(bilingual(option.label), `${name}: option ${option.value} of ${setting.id ?? '?'}`).toBe(true);
      }
    }
  });

  it.each(['ar', 'en'] as const)('shows each language its own words and never the other one (%s)', async (language) => {
    const other = language === 'ar' ? 'en' : 'ar';
    for (const name of names) {
      const schema = schemas.get(name) ?? {};
      const files = filledTheme(name, schema);
      const result = await rich.render(renderRequest(files, { template: 'index', locale: language, data: { kind: 'sample' } }));
      if (!result.ok) throw new Error(`${name}: ${JSON.stringify(result.failure)}`);
      const main = mainOf(result.html);
      expect(main, `${name}: ${other} words leaked into ${language}`).not.toContain(`${other.toUpperCase()}X`);
      expect(main, `${name}: no ${language} words shown`).toContain(`${language.toUpperCase()}X`);
    }
  }, 60_000);

  it.each(['ar', 'en'] as const)('draws nothing when it has nothing to show (%s)', async (language) => {
    const drew: string[] = [];
    for (const name of names) {
      if (SPEAKS_BY_DEFAULT.has(name)) continue;
      const result = await empty.render(renderRequest(emptyTheme(name), { template: 'index', locale: language, data: { kind: 'store', storeId: 'empty' } }));
      if (!result.ok) throw new Error(`${name}: ${JSON.stringify(result.failure)}`);
      const left = mainOf(result.html).replace(/<\/?(div|section)\b[^>]*>/gu, '').replace(/\s+/gu, '');
      if (left !== '') drew.push(`${name}: ${left.slice(0, 80)}`);
    }
    expect(drew).toEqual([]);
  }, 60_000);

  it('keeps the library stylesheet within its budget and its tokens-only rules', async () => {
    const css = await readFile(join(ROOT, 'assets', 'sections.css'), 'utf8');
    expect(Buffer.byteLength(css)).toBeLessThanOrEqual(30 * 1024);
    const body = css.replace(/\/\*[\s\S]*?\*\//gu, '');
    expect(body.split('\n').filter((line) => /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/u.test(line))).toEqual([]);
    expect(body.split('\n').filter((line) => /(^|[\s{;])(left|right|top|bottom|float)\s*:|(margin|padding|border)-(left|right|top|bottom)\b|text-align\s*:\s*(left|right)|(?<![-\w(])(min-|max-)?(width|height)\s*:/u.test(line))).toEqual([]);
    expect([...body.matchAll(/font-size\s*:\s*([^;}]+)/gu)].map((m) => (m[1] ?? '').trim()).filter((v) => !/^(var\(--t-[a-z0-9-]+\)|inherit|[0-9.]+em|[0-9.]+%)$/u.test(v))).toEqual([]);
    expect([...body.matchAll(/font-family\s*:\s*([^;}]+)/gu)].map((m) => (m[1] ?? '').trim()).filter((v) => !/^var\(--font-(body|heading)\)$/u.test(v))).toEqual([]);
  });
});
