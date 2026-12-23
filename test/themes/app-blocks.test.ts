// PLT-5 (spec 15.1): a section's schema may hold a block of the reserved type
// `@app`. In the first version the engine renders it as nothing, whatever the
// theme does with the blocks of its section, and the gate accepts it. Later an
// app fills it with a block of its own; until then no theme can show, count,
// or break on it.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_BLOCK_TYPE, RESERVED_BLOCK_TYPES } from '../../src/modules/themes/domain/contract.ts';
import type { GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import type { RenderRequest } from '../../src/modules/themes/domain/render-types.ts';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeFiles } from '../support/fake-storefront.ts';
import { baseTheme, codesOf, edit, failedWithoutBrowser, noBrowser, replaceIn } from './fixtures/gate/helpers.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 2, dataModule: FAKE });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

async function ok(files: Record<string, string>, overrides: Partial<RenderRequest> = {}): Promise<string> {
  const result = await pool.render(renderRequest(themeFiles(files), overrides));
  if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
  return result.html;
}

const section = (liquid: string, schema: object): string => `${liquid}{% schema %}${JSON.stringify(schema)}{% endschema %}`;
const SCHEMA = { name: 'Slides', settings: [], blocks: [{ type: 'slide', settings: [{ type: 'text', id: 'title', label: 'T', default: 'untitled' }] }, { type: '@app' }] };
const LOOP = '{% for block in section.blocks %}<i class="blk" data-id="{{ block.id }}" data-type="{{ block.type }}">{{ block.settings.title }}</i>{% endfor %}n={{ section.blocks.size }}';

const index = (blocks: object, order: string[]): string =>
  JSON.stringify({ sections: { main: { type: 'main', settings: {}, blocks, block_order: order } }, order: ['main'] });

describe('PLT-5: the engine renders an app block as nothing', () => {
  it('reserves the name in the contract', () => {
    expect(APP_BLOCK_TYPE).toBe('@app');
    expect(RESERVED_BLOCK_TYPES).toContain('@app');
  });

  it('renders without error, leaves the block out of the section, and every other block as it was', async () => {
    const html = await ok({
      'templates/index.json': index(
        { a: { type: 'slide', settings: { title: 'First' } }, hole: { type: '@app', settings: {} }, b: { type: 'slide', settings: {} } },
        ['a', 'hole', 'b'],
      ),
      'sections/main.liquid': section(LOOP, SCHEMA),
    });
    expect(html).toContain('<i class="blk" data-id="a" data-type="slide">First</i><i class="blk" data-id="b" data-type="slide">untitled</i>n=2');
    expect(html).not.toContain('hole');
    expect(html).not.toContain('@app');
  });

  it('shows nothing even for a theme that draws a wrapper for every block, with or without a setting', async () => {
    const html = await ok({
      'templates/index.json': index({ only: { type: '@app', settings: { anything: 'x' } } }, ['only']),
      'sections/main.liquid': section('<ul>{% for block in section.blocks %}<li class="slot">{{ block.id }}</li>{% else %}<li class="none"></li>{% endfor %}</ul>', SCHEMA),
    });
    expect(html).toContain('<ul><li class="none"></li></ul>');
    expect(html).not.toContain('slot');
    expect(html).not.toContain('only');
  });

  it('does the same for blocks in the template of a page in the other language, and for no block_order at all', async () => {
    const html = await ok(
      {
        'templates/index.json': JSON.stringify({ sections: { main: { type: 'main', settings: {}, blocks: { x: { type: '@app' }, y: { type: 'slide' } } } }, order: ['main'] }),
        'sections/main.liquid': section(LOOP, SCHEMA),
      },
      { locale: 'ar' },
    );
    expect(html).toContain('data-id="y"');
    expect(html).not.toContain('data-id="x"');
    expect(html).toContain('n=1');
  });

  it('does the same in a fixed section of the layout, whose blocks come from config/settings_data.json', async () => {
    const html = await ok({
      'layout/theme.liquid': '<html><head>{{ content_for_header }}</head><body>{% section \'header\' %}{{ content_for_layout }}</body></html>',
      'config/settings_data.json': JSON.stringify({ current: { sections: { header: { settings: {}, blocks: { app: { type: '@app' }, link: { type: 'slide', settings: { title: 'Home' } } }, block_order: ['app', 'link'] } } } }),
      'sections/header.liquid': section(LOOP, SCHEMA),
    });
    expect(html).toContain('data-id="link"');
    expect(html).not.toContain('data-id="app"');
    expect(html).toContain('n=1');
  });

  it('still refuses a block_order that names a block that is not there, app block or not', async () => {
    const result = await pool.render(renderRequest(themeFiles({ 'templates/index.json': index({ a: { type: '@app' } }, ['a', 'ghost']), 'sections/main.liquid': section(LOOP, SCHEMA) }), {}));
    expect(result.ok).toBe(false);
  });
});

const withApp = async () => {
  const base = await baseTheme();
  const hero = replaceIn(base, 'sections/hero.liquid', '"en": "Hero" },', '"en": "Hero" },\n  "blocks": [{ "type": "@app" }],');
  const looped = replaceIn(hero, 'sections/hero.liquid', '<section', '{% for block in section.blocks %}<aside class="slot">{{ block.id }}</aside>{% endfor %}\n<section');
  return replaceIn(looped, 'templates/index.json', '"hero": { "type": "hero", "settings": { "layout": "overlay" } },', '"hero": { "type": "hero", "settings": { "layout": "overlay" }, "blocks": { "app-1": { "type": "@app", "settings": {} } }, "block_order": ["app-1"] },');
};

/** The base theme with `blocks` added to the schema of its hero section. */
const run = async (blocks: readonly object[]): Promise<GateResult> => {
  const base = await baseTheme();
  const text = base.files['sections/hero.liquid'] ?? '';
  const original = /\{% schema %\}([\s\S]*?)\{% endschema %\}/u.exec(text)?.[1] ?? '{}';
  const parsed: unknown = JSON.parse(original);
  const schema = { ...(typeof parsed === 'object' && parsed !== null ? parsed : {}), blocks };
  const theme = edit(base, { set: { 'sections/hero.liquid': text.replace(/\{% schema %\}[\s\S]*?\{% endschema %\}/u, `{% schema %}${JSON.stringify(schema)}{% endschema %}`) } });
  const renderer = createRenderPool({ size: 1 });
  await renderer.ready();
  try {
    return await runGate(theme, createGateDeps({ renderer, browser: noBrowser }));
  } finally {
    await renderer.close();
  }
};

describe('PLT-5: the gate accepts a theme with an app block', () => {
  let result: GateResult;

  beforeAll(async () => {
    const renderer = createRenderPool({ size: 2 });
    await renderer.ready();
    try {
      result = await runGate(await withApp(), createGateDeps({ renderer, browser: noBrowser }));
    } finally {
      await renderer.close();
    }
  }, 120_000);

  it('passes every check that does not need the browser, the schema check and the render check among them', () => {
    expect(failedWithoutBrowser(result)).toEqual([]);
    expect(codesOf(result, 'b4')).toEqual([]);
    expect(codesOf(result, 'b6')).toEqual([]);
  });

  it('is the app block of the theme that is accepted, not a theme the gate did not read', async () => {
    const theme = await withApp();
    expect(theme.files['sections/hero.liquid']).toContain('"@app"');
    expect(theme.files['templates/index.json']).toContain('"@app"');
  });
});

describe('PLT-5: the gate keeps the name for the app', () => {

  it('refuses an @app block that brings settings of its own: the app brings the settings', async () => {
    const result = await run([{ type: '@app', settings: [{ type: 'text', id: 'x', label: 'X' }] }]);
    expect(codesOf(result, 'b4')).toContain('b4.block_type_reserved');
  });

  it('refuses any other block type that begins with @', async () => {
    const result = await run([{ type: '@shop' }]);
    expect(codesOf(result, 'b4')).toContain('b4.block_type_reserved');
  });

  it('accepts an @app block that says nothing more, and one declared next to an ordinary block', async () => {
    expect(codesOf(await run([{ type: '@app' }]), 'b4')).toEqual([]);
    expect(codesOf(await run([{ type: 'slide', settings: [{ type: 'text', id: 'title', label: 'T' }] }, { type: '@app' }]), 'b4')).toEqual([]);
  });

  it('refuses the same @app block declared twice, as it does any block', async () => {
    expect(codesOf(await run([{ type: '@app' }, { type: '@app' }]), 'b4')).toContain('b4.setting_duplicate');
  });
});

describe('PLT-5: the contract says so', () => {
  it('names the block type in docs/spec/theme-liquid.md', async () => {
    const text = await readFile(fileURLToPath(new URL('../../docs/spec/theme-liquid.md', import.meta.url)), 'utf8');
    expect(text).toContain('`@app`');
  });
});
