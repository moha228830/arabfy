// THM-2: for each check b1..b11 at least one minimal broken theme (the base
// theme plus one change) that fails exactly that check, with the expected
// problem code. b7 and b8 are in gate-rejects.browser.test.ts. THM-18 (SVG,
// symlink, service worker) and THM-20's gate half (the query budget) are here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GateCheckId } from '../../src/modules/themes/domain/gate-types.ts';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { appendTo, baseTheme, codesOf, edit, failedWithoutBrowser, noBrowser, prependTo, replaceIn } from './fixtures/gate/helpers.ts';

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

interface Case {
  readonly name: string;
  readonly check: GateCheckId;
  readonly code: string;
  readonly theme: () => GateInput;
  readonly options?: { readonly pageRenderMs: number };
}

const manyReads = Array.from({ length: 45 }, (_, i) => `{{ collections['c${i}'].title }}`).join('');
// Slow enough to pass 60 ms on a fast processor (40,000 rounds did not, on CI),
// and still far under the 2 s render kill even on a loaded machine (about 0.3 s here).
// It sits in the hero, which only the home page shows, so the other pages stay fast.
const heavy = "{% for i in (1..150000) %}{% assign s = i | plus: 1 | times: 2 | minus: 1 %}{% endfor %}";
const ids = (n: number): string => String(n);

const CASES: readonly Case[] = [
  // b1: structure
  { name: 'a required template is missing', check: 'b1', code: 'b1.file_missing', theme: () => edit(base, { remove: ['templates/cart.json'] }) },
  { name: 'a required locale file is missing', check: 'b1', code: 'b1.file_missing', theme: () => edit(base, { remove: ['locales/en.json'] }) },
  { name: 'THM-18: an SVG file', check: 'b1', code: 'b1.svg_forbidden', theme: () => edit(base, { binaries: { 'assets/logo.svg': { bytes: 400, sniff: 'svg' } } }) },
  { name: 'THM-18: an SVG hidden under a png name', check: 'b1', code: 'b1.svg_forbidden', theme: () => edit(base, { binaries: { 'assets/logo.png': { bytes: 400, sniff: 'svg' } } }) },
  { name: 'THM-18: a symbolic link', check: 'b1', code: 'b1.symlink', theme: () => edit(base, { symlinks: ['assets/theme.css'] }) },
  { name: 'an image whose bytes are not its extension', check: 'b1', code: 'b1.image_type_mismatch', theme: () => edit(base, { binaries: { 'assets/a.png': { bytes: 400, sniff: 'jpeg' } } }) },
  { name: 'a folder outside the contract', check: 'b1', code: 'b1.folder_not_allowed', theme: () => edit(base, { set: { 'scripts/x.js': 'var a = 1;' } }) },
  { name: 'an extension outside the folder list', check: 'b1', code: 'b1.extension_not_allowed', theme: () => edit(base, { set: { 'assets/page.html': '<p>x</p>' } }) },
  { name: 'a path that climbs out of the theme', check: 'b1', code: 'b1.path_invalid', theme: () => edit(base, { set: { 'assets/../escape.css': 'a{}' } }) },
  { name: 'a layout without content_for_header', check: 'b1', code: 'b1.layout_output_missing', theme: () => replaceIn(base, 'layout/theme.liquid', '{{ content_for_header }}', '') },
  { name: 'a layout without content_for_layout', check: 'b1', code: 'b1.layout_output_missing', theme: () => replaceIn(base, 'layout/theme.liquid', '{{ content_for_layout }}', '') },
  { name: 'an extra template that does not exist', check: 'b1', code: 'b1.file_missing', theme: () => edit(base, { extraTemplates: ['page.nowhere'] }) },
  {
    name: 'more files than the limit',
    check: 'b1',
    code: 'b1.too_many_files',
    theme: () => edit(base, { set: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`assets/f${ids(i)}.css`, 'a{}'])) }),
  },

  // b2: reading
  { name: 'a Liquid file with an unclosed tag', check: 'b2', code: 'b2.liquid_syntax', theme: () => prependTo(base, 'sections/hero.liquid', '{% if true %}') },
  { name: 'a Liquid file with an output never closed', check: 'b2', code: 'b2.liquid_syntax', theme: () => prependTo(base, 'sections/hero.liquid', '{{ product.title ') },
  { name: 'a JSON file that does not parse', check: 'b2', code: 'b2.json_invalid', theme: () => edit(base, { set: { 'config/settings_data.json': '{"current": ' } }) },
  { name: 'a template JSON that does not parse', check: 'b2', code: 'b2.json_invalid', theme: () => edit(base, { set: { 'templates/index.json': 'not json' } }) },

  // b3: what is allowed
  { name: 'the include tag', check: 'b3', code: 'b3.tag_not_allowed', theme: () => prependTo(base, 'sections/hero.liquid', "{% include 'icon' %}") },
  { name: 'a tag nobody defined', check: 'b3', code: 'b3.tag_not_allowed', theme: () => prependTo(base, 'sections/hero.liquid', '{% frobnicate 1 %}') },
  { name: 'a tag nobody defined inside a liquid tag', check: 'b3', code: 'b3.tag_not_allowed', theme: () => prependTo(base, 'sections/hero.liquid', '{% liquid\nassign a = 1\nlayout none\n%}') },
  { name: 'a filter outside the list', check: 'b3', code: 'b3.filter_not_allowed', theme: () => prependTo(base, 'sections/hero.liquid', "{{ 'x' | pluralize }}") },
  { name: 'a filter outside the list inside an assign', check: 'b3', code: 'b3.filter_not_allowed', theme: () => prependTo(base, 'sections/hero.liquid', "{% assign a = 'x' | sort_numeric %}") },
  { name: 'a global object outside the contract', check: 'b3', code: 'b3.object_not_allowed', theme: () => prependTo(base, 'sections/hero.liquid', '{{ customer.email }}') },
  { name: 'a form type the engine does not implement', check: 'b3', code: 'b3.form_type_not_allowed', theme: () => prependTo(base, 'sections/hero.liquid', "{% form 'login' %}{% endform %}") },

  // b4: schemas
  { name: 'a section reading a setting its schema lacks', check: 'b4', code: 'b4.setting_undefined', theme: () => prependTo(base, 'sections/hero.liquid', '{{ section.settings.not_defined }}') },
  { name: 'a block reading a setting its schema lacks', check: 'b4', code: 'b4.setting_undefined', theme: () => prependTo(base, 'sections/faq.liquid', '{% for block in section.blocks %}{{ block.settings.not_defined }}{% endfor %}') },
  { name: 'a theme setting that settings_schema.json lacks', check: 'b4', code: 'b4.setting_undefined', theme: () => prependTo(base, 'sections/footer.liquid', '{{ settings.not_defined }}') },
  { name: 'a schema that is not JSON', check: 'b4', code: 'b4.schema_invalid', theme: () => replaceIn(base, 'sections/hero.liquid', '{% schema %}', '{% schema %}\n{ not json') },
  { name: 'a section without a schema', check: 'b4', code: 'b4.schema_missing', theme: () => edit(base, { set: { 'sections/plain.liquid': '<p>plain</p>' } }) },
  { name: 'a setting type outside the list', check: 'b4', code: 'b4.setting_type_unknown', theme: () => replaceIn(base, 'sections/hero.liquid', '"type": "text"', '"type": "colour"') },
  { name: 'two settings with one id', check: 'b4', code: 'b4.setting_duplicate', theme: () => replaceIn(base, 'sections/hero.liquid', '"settings": [', '"settings": [{"type":"text","id":"heading","label":"x"},') },
  { name: 'a template setting its section does not define', check: 'b4', code: 'b4.setting_undefined', theme: () => replaceIn(base, 'templates/index.json', '"settings": {}', '"settings": { "nope": "x" }') },

  // b5: sizes
  { name: 'a text file over 256 KB', check: 'b5', code: 'b5.text_too_large', theme: () => edit(base, { set: { 'assets/big.css': `/* ${'a'.repeat(257 * 1024)} */` } }) },
  { name: 'an image over 2 MB', check: 'b5', code: 'b5.image_too_large', theme: () => edit(base, { binaries: { 'assets/big.png': { bytes: 2 * 1024 * 1024 + 1, sniff: 'png' } } }) },
  {
    name: 'a theme over 30 MB',
    check: 'b5',
    code: 'b5.theme_too_large',
    theme: () => edit(base, { binaries: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`assets/p${ids(i)}.png`, { bytes: 2 * 1024 * 1024, sniff: 'png' as const }])) }),
  },

  // b6: rendering
  { name: 'a render error on every page', check: 'b6', code: 'b6.render_error', theme: () => prependTo(base, 'sections/footer.liquid', "{% render 'no-such-snippet' %}") },
  { name: 'THM-20: more than 40 data loads on a page', check: 'b6', code: 'b6.query_budget', theme: () => prependTo(base, 'sections/footer.liquid', manyReads) },

  // b9: outside the platform
  { name: 'an inline script', check: 'b9', code: 'b9.inline_script', theme: () => prependTo(base, 'sections/hero.liquid', '<script>var a = 1;</script>') },
  { name: 'an onclick attribute', check: 'b9', code: 'b9.event_attribute', theme: () => prependTo(base, 'sections/hero.liquid', '<p onclick="a()">x</p>') },
  { name: 'a javascript: link', check: 'b9', code: 'b9.javascript_url', theme: () => prependTo(base, 'sections/hero.liquid', '<a href="javascript:void(0)">x</a>') },
  { name: 'a javascript: link spelled with entities', check: 'b9', code: 'b9.javascript_url', theme: () => prependTo(base, 'sections/hero.liquid', '<a href="java&#115;cript:void(0)">x</a>') },
  { name: 'an absolute URL', check: 'b9', code: 'b9.external_url', theme: () => prependTo(base, 'sections/hero.liquid', '<img src="https://cdn.example.test/a.png" alt="">') },
  { name: 'a protocol-relative URL', check: 'b9', code: 'b9.external_url', theme: () => prependTo(base, 'sections/hero.liquid', '<link rel="stylesheet" href="//fonts.example.test/x.css">') },
  { name: 'an external script src', check: 'b9', code: 'b9.external_url', theme: () => prependTo(base, 'sections/hero.liquid', '<script src="https://cdn.example.test/x.js"></script>') },
  { name: 'eval in a JS file', check: 'b9', code: 'b9.js_eval', theme: () => appendTo(base, 'assets/theme.js', '\neval("1+1");\n') },
  { name: 'new Function in a JS file', check: 'b9', code: 'b9.js_eval', theme: () => appendTo(base, 'assets/theme.js', '\nconst f = new Function("return 1");\n') },
  { name: 'THM-18: a service worker registered by a JS file', check: 'b9', code: 'b9.js_service_worker', theme: () => appendTo(base, 'assets/theme.js', "\nnavigator.serviceWorker.register('/sw.js');\n") },
  { name: 'importScripts in a JS file', check: 'b9', code: 'b9.js_service_worker', theme: () => appendTo(base, 'assets/theme.js', "\nimportScripts('a.js');\n") },
  { name: 'a string passed to setTimeout', check: 'b9', code: 'b9.js_string_timer', theme: () => appendTo(base, 'assets/theme.js', "\nsetTimeout('go()', 10);\n") },
  { name: 'a CSS @import of a URL', check: 'b9', code: 'b9.css_external', theme: () => appendTo(base, 'assets/theme.css', "\n@import url('https://fonts.example.test/a.css');\n") },
  { name: 'a CSS url() of another site', check: 'b9', code: 'b9.css_external', theme: () => appendTo(base, 'assets/theme.css', '\n.a { background: url(//img.example.test/a.png); }\n') },
  { name: 'an external url() in an inline style attribute', check: 'b9', code: 'b9.css_external', theme: () => prependTo(base, 'sections/hero.liquid', '<div style="background:url(https://img.example.test/a.png)"></div>') },

  // b10: language
  { name: 'a key in ar that en lacks', check: 'b10', code: 'b10.locale_key_mismatch', theme: () => replaceIn(base, 'locales/en.json', '"home": "Home"', '"home_gone": "Home"') },
  { name: 'a t key that no locale file has', check: 'b10', code: 'b10.key_missing', theme: () => prependTo(base, 'sections/hero.liquid', "{{ 'no.such.key' | t }}") },
  { name: 'Arabic in the English locale file', check: 'b10', code: 'b10.arabic_in_english', theme: () => replaceIn(base, 'locales/en.json', '"home": "Home"', '"home": "الرئيسية"') },
  { name: 'English in the Arabic locale file', check: 'b10', code: 'b10.english_in_arabic', theme: () => replaceIn(base, 'locales/ar.json', '"home": "الرئيسية"', '"home": "Home page"') },
  { name: 'literal Arabic text in a template reaches the English render', check: 'b10', code: 'b10.arabic_in_english', theme: () => prependTo(base, 'sections/hero.liquid', '<p>أهلا بكم في متجرنا</p>') },
  { name: 'literal English text in a template reaches the Arabic render', check: 'b10', code: 'b10.english_in_arabic', theme: () => prependTo(base, 'sections/hero.liquid', '<p>Welcome to our shop</p>') },

  // b11: speed
  { name: 'a page that renders too slowly', check: 'b11', code: 'b11.render_slow', theme: () => prependTo(base, 'sections/hero.liquid', heavy), options: { pageRenderMs: 60 } },
];

describe('THM-2: each broken theme fails exactly its check, with its code', () => {
  for (const c of CASES) {
    it(`${c.check}: ${c.name}`, async () => {
      const result = await runGate(c.theme(), createGateDeps({ renderer: pool, browser: noBrowser, options: c.options }));
      expect(failedWithoutBrowser(result)).toEqual([c.check]);
      expect(codesOf(result, c.check)).toContain(c.code);
      expect(result.passed).toBe(false);
    });
  }

  it('covers every check that needs no browser', () => {
    const covered = new Set(CASES.map((c) => c.check));
    for (const id of ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b9', 'b10', 'b11'] as const) expect(covered.has(id), id).toBe(true);
  });
});

describe('problems are written for the merchant and for the build engine', () => {
  it('carries a message in both languages, the file, and no Latin text in the Arabic one beyond code', async () => {
    const result = await runGate(prependTo(base, 'sections/hero.liquid', '<p onclick="a()">x</p>'), createGateDeps({ renderer: pool, browser: noBrowser }));
    const problem = result.checks.find((c) => c.id === 'b9')?.problems[0];
    expect(problem?.file).toBe('sections/hero.liquid');
    expect(problem?.message.en).toMatch(/onclick/u);
    expect(problem?.message.ar).toMatch(/[؀-ۿ]/u);
    expect(problem?.message.en).not.toMatch(/[؀-ۿ]/u);
  });
});
