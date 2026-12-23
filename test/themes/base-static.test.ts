// Static checks on themes/base that need no renderer: structure, contract
// lists, locales, banned constructs and settings. Rendering is the gate's job.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LIMITS, REQUIRED_FILES, REQUIRED_TEMPLATES, THEME_FOLDERS } from '../../src/modules/themes/domain/contract.ts';

const ROOT = fileURLToPath(new URL('../../themes/base', import.meta.url));
const TEXT_EXTENSIONS = new Set(['.liquid', '.json', '.css', '.js']);

const jsonSchema = z.json();
type Json = z.infer<typeof jsonSchema>;

function files(): string[] {
  return readdirSync(ROOT, { recursive: true, encoding: 'utf8' })
    .map((p) => p.split('\\').join('/'))
    // `presets/` is the platform's data about the theme (PRESET_DIR), not a part of it.
    .filter((p) => !p.startsWith('presets/') && statSync(join(ROOT, p)).isFile())
    .toSorted();
}
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const readJson = (path: string): Json => jsonSchema.parse(JSON.parse(read(path)));
const textFiles = (): string[] => files().filter((f) => TEXT_EXTENSIONS.has(extname(f)));
const liquidFiles = (): string[] => files().filter((f) => f.endsWith('.liquid'));

function record(value: Json | undefined): Record<string, Json> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return value;
}
const text = (value: Json | undefined): string => (typeof value === 'string' ? value : '');
function list(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : [];
}

function flatten(value: Json, prefix = ''): string[] {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([k, v]) => flatten(v, prefix === '' ? k : `${prefix}.${k}`));
  }
  return [prefix];
}

const localeKeys = (locale: 'ar' | 'en'): string[] => flatten(readJson(`locales/${locale}.json`)).toSorted();
const localeStrings = (locale: 'ar' | 'en'): string[] =>
  JSON.stringify(readJson(`locales/${locale}.json`)).match(/"[^"]*"(?!\s*:)/gu) ?? [];

function schemaOf(path: string): Record<string, Json> {
  const match = /\{%-?\s*schema\s*-?%\}([\s\S]*?)\{%-?\s*endschema\s*-?%\}/u.exec(read(path));
  expect(match, `${path} has a {% schema %}`).not.toBeNull();
  return record(jsonSchema.parse(JSON.parse(match?.[1] ?? '{}')));
}
const settingIds = (settings: Json | undefined): string[] =>
  list(settings).map((s) => text(record(s)['id']));

function sectionNames(): string[] {
  return files().filter((f) => f.startsWith('sections/')).map((f) => f.slice('sections/'.length, -'.liquid'.length));
}

describe('base theme: structure', () => {
  it('has every required file and template', () => {
    const present = new Set(files());
    for (const required of REQUIRED_FILES) expect(present.has(required), required).toBe(true);
    for (const template of REQUIRED_TEMPLATES) expect(present.has(`templates/${template}.json`), template).toBe(true);
    expect(present.has('templates/list-collections.json')).toBe(true);
  });

  it('keeps every file in a folder and with an extension THEME_FOLDERS allows', () => {
    for (const file of files()) {
      const [folder, ...rest] = file.split('/');
      const allowed = THEME_FOLDERS[folder ?? ''];
      expect(allowed, `${file}: unknown folder`).toBeDefined();
      expect(rest.length, `${file}: files sit directly in their folder`).toBe(1);
      expect(allowed?.includes(extname(file)), `${file}: extension`).toBe(true);
    }
  });

  it('outputs content_for_header and content_for_layout in the layout, with lang and dir', () => {
    const layout = read('layout/theme.liquid');
    expect(layout).toContain('{{ content_for_header }}');
    expect(layout).toContain('{{ content_for_layout }}');
    expect(layout).toMatch(/<html[^>]*\blang=/u);
    expect(layout).toMatch(/<html[^>]*\bdir=/u);
    expect(layout).toContain("{% section 'header' %}");
    expect(layout).toContain("{% section 'footer' %}");
  });

  it('parses every JSON file', () => {
    for (const file of files().filter((f) => f.endsWith('.json'))) expect(() => readJson(file), file).not.toThrow();
  });

  it('stays within LIMITS', () => {
    const all = files();
    expect(all.length).toBeLessThanOrEqual(LIMITS.fileCount);
    let total = 0;
    for (const file of all) {
      const size = statSync(join(ROOT, file)).size;
      total += size;
      const limit = TEXT_EXTENSIONS.has(extname(file)) ? LIMITS.textFileBytes : LIMITS.imageFileBytes;
      expect(size, file).toBeLessThanOrEqual(limit);
    }
    expect(total).toBeLessThanOrEqual(LIMITS.themeBytes);
  });
});

describe('base theme: nothing the CSP or the gate rejects', () => {
  it('has no <script> tag in any liquid file (scripts come from script_tag)', () => {
    for (const file of liquidFiles()) expect(read(file), file).not.toMatch(/<script/iu);
  });

  it('has no on*= event attribute in any liquid file', () => {
    for (const file of liquidFiles()) expect(read(file), file).not.toMatch(/\son[a-z]+\s*=/iu);
  });

  it('has no external URL or protocol-relative URL in any text file', () => {
    // The one address that leaves the platform is the order-by-WhatsApp link (spec 10.5), and only in its own snippet.
    for (const file of textFiles()) {
      const body = file === 'snippets/whatsapp-order.liquid' ? read(file).replaceAll('href="https://wa.me/', 'href="') : read(file);
      expect(body, file).not.toMatch(/https?:|\/\//iu);
    }
  });

  it('uses no include tag, no eval and no service worker', () => {
    for (const file of liquidFiles()) expect(read(file), file).not.toMatch(/\{%-?\s*include\b/u);
    for (const file of files().filter((f) => f.endsWith('.js'))) {
      expect(read(file), file).not.toMatch(/\beval\s*\(|new Function|serviceWorker/u);
    }
  });
});

describe('base theme: locales', () => {
  it('has identical keys in ar and en', () => {
    expect(localeKeys('ar')).toEqual(localeKeys('en'));
    expect(localeKeys('ar').length).toBeGreaterThan(40);
  });

  it('keeps Arabic out of en and Latin letters out of ar', () => {
      expect(localeStrings('en').filter((s) => /[\u0600-\u06FF]/u.test(s))).toEqual([]);
    expect(localeStrings('ar').filter((s) => /[A-Za-z]/u.test(s))).toEqual([]);
  });

  it('defines every key a liquid file passes to | t, in both locales', () => {
    const defined = new Set(localeKeys('ar'));
    const used = new Set<string>();
    for (const file of liquidFiles()) {
      for (const m of read(file).matchAll(/'([\w.]+)'\s*\|\s*t\b/gu)) used.add(m[1] ?? '');
    }
    expect(used.size).toBeGreaterThan(30);
    for (const key of used) expect(defined.has(key), `missing locale key ${key}`).toBe(true);
  });
});

describe('base theme: sections, templates and settings', () => {
  it('gives every section a valid schema with a name and unique setting ids', () => {
    for (const name of sectionNames()) {
      const schema = schemaOf(`sections/${name}.liquid`);
      const words = schema['name'];
      expect(typeof words === 'object' ? record(words)['ar'] : words, `${name}: Arabic name`).toEqual(expect.any(String));
      expect(typeof words === 'object' ? record(words)['en'] : words, `${name}: English name`).toEqual(expect.any(String));
      const ids = settingIds(schema['settings']);
      expect(new Set(ids).size, `${name}: duplicate setting id`).toBe(ids.length);
      for (const s of list(schema['settings'])) {
        expect(typeof record(s)['type'], `${name}: setting type`).toBe('string');
      }
    }
  });

  it('defines every section.settings.X and block.settings.X a section reads', () => {
    for (const name of sectionNames()) {
      const path = `sections/${name}.liquid`;
      const schema = schemaOf(path);
      const sectionIds = new Set(settingIds(schema['settings']));
      const blockIds = new Set(list(schema['blocks']).flatMap((b) => settingIds(record(b)['settings'])));
      const source = read(path);
      for (const m of source.matchAll(/\bsection\.settings\.(\w+)/gu)) {
        expect(sectionIds.has(m[1] ?? ''), `${name}: section.settings.${m[1]}`).toBe(true);
      }
      for (const m of source.matchAll(/\bblock\.settings\.(\w+)/gu)) {
        expect(blockIds.has(m[1] ?? ''), `${name}: block.settings.${m[1]}`).toBe(true);
      }
    }
  });

  it('defines every settings.X a liquid file reads in settings_schema.json', () => {
    const defined = new Set(
      list(readJson('config/settings_schema.json')).flatMap((group) => settingIds(record(group)['settings'])),
    );
    expect(defined.size).toBeGreaterThan(8);
    for (const file of liquidFiles()) {
      for (const m of read(file).matchAll(/(?<![\w.])settings\.(\w+)/gu)) {
        expect(defined.has(m[1] ?? ''), `${file}: settings.${m[1]}`).toBe(true);
      }
    }
  });

  it('gives settings_data.json a current object holding a value for every schema setting', () => {
    const data = record(readJson('config/settings_data.json'));
    const current = record(data['current']);
    for (const group of list(readJson('config/settings_schema.json'))) {
      for (const id of settingIds(record(group)['settings'])) expect(id in current, id).toBe(true);
    }
  });

  it('nests sections inside current, and defaults page links to /pages/<handle>', () => {
    const data = record(readJson('config/settings_data.json'));
    expect('sections' in data).toBe(false);
    const sections = record(record(data['current'])['sections']);
    for (const name of ['header', 'footer']) expect(name in sections, name).toBe(true);
    const footer = schemaOf('sections/footer.liquid');
    const defaults = Object.fromEntries(
      list(footer['settings']).map((s) => [text(record(s)['id']), text(record(s)['default'])]),
    );
    expect(defaults['about_url']).toBe('/pages/about');
    expect(defaults['shipping_url']).toBe('/pages/shipping');
    const set = record(record(sections['footer'])['settings']);
    expect(text(set['about_url'])).toBe('/pages/about');
    expect(text(set['shipping_url'])).toBe('/pages/shipping');
    expect(read('sections/footer.liquid')).not.toMatch(/["']\/(about|shipping)["']/u);
  });

  it('uses the search route with q, and an empty cart state', () => {
    for (const file of ['sections/header.liquid', 'sections/main-search.liquid']) {
      expect(read(file), file).toContain('action="{{ routes.search_url }}"');
      expect(read(file), file).toContain('name="q"');
    }
    expect(read('sections/main-cart.liquid')).toContain("'cart.empty' | t");
  });

  it('makes every template list only sections that exist, with settings their schema defines', () => {
    const names = new Set(sectionNames());
    for (const file of files().filter((f) => f.startsWith('templates/'))) {
      const template = record(readJson(file));
      const sections = record(template['sections']);
      expect(list(template['order']).length, file).toBeGreaterThan(0);
      for (const id of list(template['order'])) expect(text(id) in sections, `${file}: ${text(id)}`).toBe(true);
      for (const [id, raw] of Object.entries(sections)) {
        const section = record(raw);
        const type = text(section['type']);
        expect(names.has(type), `${file}: section ${id} has type ${type}`).toBe(true);
        const allowed = new Set(settingIds(schemaOf(`sections/${type}.liquid`)['settings']));
        for (const key of Object.keys(record(section['settings']))) {
          expect(allowed.has(key), `${file}: ${id}.${key}`).toBe(true);
        }
      }
    }
  });

  it('only renders sections and snippets that exist', () => {
    const present = new Set(files());
    for (const file of liquidFiles()) {
      for (const m of read(file).matchAll(/\{%-?\s*section\s+'([\w-]+)'/gu)) {
        expect(present.has(`sections/${m[1]}.liquid`), `${file}: section ${m[1]}`).toBe(true);
      }
      for (const m of read(file).matchAll(/\{%-?\s*render\s+'([\w-]+)'/gu)) {
        expect(present.has(`snippets/${m[1]}.liquid`), `${file}: snippet ${m[1]}`).toBe(true);
      }
    }
    expect(present.has('sections/header.liquid') && present.has('sections/footer.liquid')).toBe(true);
  });

  it('has the add-to-cart form and the cart and checkout links the gate looks for', () => {
    expect(read('sections/main-product.liquid')).toContain("{% form 'cart_add', product %}");
    expect(read('sections/header.liquid')).toContain('routes.cart_url');
    expect(read('sections/main-cart.liquid')).toContain("{% form 'checkout' %}");
  });
});
