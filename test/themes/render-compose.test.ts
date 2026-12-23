// Composition (spec §11.1, §11.3) and the engine's own tags and filters
// (docs/spec/theme-liquid.md).
import { readdir, readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RenderRequest } from '../../src/modules/themes/domain/render-types.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeFiles } from '../support/fake-storefront.ts';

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

const section = (liquid: string, schema = '{"name":"S","settings":[]}'): string => `${liquid}{% schema %}${schema}{% endschema %}`;

const ONE_MAIN = (settings: object = {}): string =>
  JSON.stringify({ sections: { main: { type: 'main', settings } }, order: ['main'] });

describe('page composition', () => {
  it('renders sections in order, each in its wrapper, inside the layout with the head', async () => {
    const html = await ok(
      {
        'templates/index.json': JSON.stringify({
          sections: { a: { type: 'one', settings: {} }, b: { type: 'two', settings: {} } },
          order: ['b', 'a'],
        }),
        'sections/one.liquid': section('ONE'),
        'sections/two.liquid': section('TWO'),
      },
      { head: '<title>Head</title>' },
    );
    expect(html).toContain('<title>Head</title>');
    expect(html.indexOf('<div id="section-b" class="section section-two">TWO</div>')).toBeGreaterThan(0);
    expect(html.indexOf('section-b')).toBeLessThan(html.indexOf('section-a'));
    expect(html).toContain('<div id="section-a" class="section section-one">ONE</div>');
  });

  it('takes setting defaults from the schema and values from the template', async () => {
    const html = await ok({
      'templates/index.json': ONE_MAIN({ heading: 'From template' }),
      'sections/main.liquid': section(
        '{{ section.settings.heading }}|{{ section.settings.size }}|{{ section.settings.on }}|{{ section.id }}',
        JSON.stringify({ name: 'S', settings: [{ type: 'text', id: 'heading', label: 'H', default: 'Default' }, { type: 'range', id: 'size', label: 'N', default: 4 }, { type: 'checkbox', id: 'on', label: 'O', default: true }] }),
      ),
    });
    expect(html).toContain('From template|4|true|main');
  });

  it('lists blocks in block_order with their settings and types', async () => {
    const html = await ok({
      'templates/index.json': JSON.stringify({
        sections: {
          main: {
            type: 'main',
            settings: {},
            blocks: { b1: { type: 'slide', settings: { t: 'one' } }, b2: { type: 'slide', settings: {} } },
            block_order: ['b2', 'b1'],
          },
        },
        order: ['main'],
      }),
      'sections/main.liquid': section(
        '{% for block in section.blocks %}[{{ block.id }}:{{ block.type }}:{{ block.settings.t }}]{% endfor %}',
        JSON.stringify({ name: 'S', settings: [], blocks: [{ type: 'slide', name: 'Slide', settings: [{ type: 'text', id: 't', label: 'T', default: 'dflt' }] }] }),
      ),
    });
    expect(html).toContain('[b2:slide:dflt][b1:slide:one]');
  });

  it('renders a static section with settings from settings_data.json current.sections', async () => {
    const html = await ok({
      'layout/theme.liquid': "{% section 'header' %}|{{ content_for_layout }}",
      'sections/header.liquid': section('H:{{ section.settings.logo_text }}', JSON.stringify({ name: 'H', settings: [{ type: 'text', id: 'logo_text', label: 'L', default: 'dflt' }] })),
      'config/settings_data.json': JSON.stringify({ current: { sections: { header: { settings: { logo_text: 'Mine' } } } } }),
    });
    expect(html).toContain('<div id="section-header" class="section section-header">H:Mine</div>|');
  });

  it('sections renders several fixed sections in a row', async () => {
    const html = await ok({
      'layout/theme.liquid': "{% sections 'a', 'b' %}",
      'sections/a.liquid': section('A'),
      'sections/b.liquid': section('B'),
    });
    expect(html).toBe('<div id="section-a" class="section section-a">A</div><div id="section-b" class="section section-b">B</div>');
  });

  it('exposes theme settings under settings, with schema defaults', async () => {
    const html = await ok({
      'config/settings_schema.json': JSON.stringify([{ name: 'C', settings: [{ type: 'color', id: 'c1', label: 'x', default: '#111' }, { type: 'color', id: 'c2', label: 'y', default: '#222' }] }]),
      'config/settings_data.json': JSON.stringify({ current: { c2: '#999' } }),
      'sections/main.liquid': '{{ settings.c1 }}{{ settings.c2 }}',
    });
    expect(html).toContain('#111#999');
  });

  it('the section tag skips a schema and prints nothing of it', async () => {
    const html = await ok({ 'sections/main.liquid': section('visible', '{"name":"secret-name","settings":[]}') });
    expect(html).toContain('visible');
    expect(html).not.toContain('secret-name');
  });

  it('style emits a style element with the body rendered', async () => {
    const html = await ok({ 'sections/main.liquid': '{% style %}.a{width:{{ 3 | plus: 4 }}px}{% endstyle %}' });
    expect(html).toContain('<style>.a{width:7px}</style>');
  });

  it('an unknown section id in a template is a render failure naming it', async () => {
    const result = await pool.render(
      renderRequest(themeFiles({ 'templates/index.json': JSON.stringify({ sections: {}, order: ['ghost'] }) })),
    );
    expect(result).toMatchObject({ ok: false, failure: { kind: 'liquid' } });
    if (!result.ok && result.failure.kind === 'liquid') expect(result.failure.message).toContain('ghost');
  });

  it('a section whose settings name an external image is refused', async () => {
    const result = await pool.render(
      renderRequest(
        themeFiles({
          'templates/index.json': ONE_MAIN({ pic: { src: 'https://evil.example/x.png', alt: '', width: 1, height: 1 } }),
          'sections/main.liquid': section('x', JSON.stringify({ name: 'S', settings: [{ type: 'image_picker', id: 'pic', label: 'P' }] })),
        }),
      ),
    );
    expect(result.ok).toBe(false);
  });

  it('an image_picker object from the platform reaches the template', async () => {
    const html = await ok({
      'templates/index.json': ONE_MAIN({ pic: { src: '/media/a.png', alt: 'A', width: 800, height: 400 } }),
      'sections/main.liquid': section(
        '{{ section.settings.pic | image_url: width: 400 | img_tag: section.settings.pic.alt }}',
        JSON.stringify({ name: 'S', settings: [{ type: 'image_picker', id: 'pic', label: 'P' }] }),
      ),
    });
    expect(html).toContain('<img src="/media/a.png?width=400" alt="A" width="400" height="200" loading="lazy">');
  });
});

describe('objects', () => {
  it('shop, request, routes and template are plain data', async () => {
    const html = await ok(
      { 'sections/main.liquid': '{{ shop.name }}|{{ shop.currency }}|{{ request.locale }}|{{ request.path }}|{{ request.page_type }}|{{ routes.cart_url }}|{{ template.name }}' },
      { path: '/x', locale: 'ar' },
    );
    expect(html).toContain('متجر|QAR|ar|/x|index|/cart|index');
  });

  it('cart is an empty cart in m1', async () => {
    const html = await ok({ 'sections/main.liquid': '{{ cart.item_count }}|{{ cart.items.size }}|{{ cart.total_price }}|{{ cart.currency }}' });
    expect(html).toContain('0|0|0|QAR');
  });

  it('product maps prices to minor units, urls and variants', async () => {
    const html = await ok(
      { 'sections/main.liquid': '{{ product.title }}|{{ product.url }}|{{ product.price }}|{{ product.price_min }}|{{ product.variants.size }}|{{ product.selected_or_first_available_variant.id }}|{{ product.available }}|{{ product.featured_image.src }}' },
      { template: 'product', handle: 'product-3' },
    );
    expect(html).toContain('Product 3|/products/product-3|12503|12503|1|var_product-3|true|/media/product-3.png');
  });

  it('page content is plain text and its url is /pages/<handle>', async () => {
    const html = await ok({ 'sections/main.liquid': '{{ page.title }}|{{ page.url }}|{{ page.content | newline_to_br }}' }, { template: 'page', handle: 'about' });
    expect(html).toContain('About|/pages/about|Line one<br />');
  });

  it('collections[all] reads all products, and a missing product is empty', async () => {
    const html = await ok({ 'sections/main.liquid': "[{{ collections['all'].products.size }}][{{ product.title }}]" }, { template: 'product', handle: 'missing' });
    expect(html).toContain('[48][]');
  });

  it('for over collections lists them, and keyed access still works', async () => {
    const html = await ok({ 'sections/main.liquid': "{% for c in collections %}[{{ c.handle }}]{% endfor %}{{ collections.y.title }}" });
    expect(html).toContain('[x][y][z]Collection y');
  });

  it('search results come from q', async () => {
    const html = await ok({ 'sections/main.liquid': '{{ search.terms }}|{{ search.results_count }}|{% for p in search.results limit: 2 %}[{{ p.handle }}]{% endfor %}' }, { template: 'search', query: { q: 'Product 1' } });
    expect(html).toContain('Product 1|12|[product-1][product-10]');
  });

  it('undefined variables render empty and do not fail', async () => {
    const html = await ok({ 'sections/main.liquid': '[{{ nothing.here }}]' });
    expect(html).toContain('[]');
  });
});

describe('engine filters', () => {
  it('money formats by locale and keeps the minor-unit rule', async () => {
    const files = { 'sections/main.liquid': '{{ 12500 | money }}|{{ 12500 | money_without_currency }}|{{ 5 | money }}' };
    expect(await ok(files, { locale: 'ar' })).toContain('125.00 ر.ق|125.00|0.05 ر.ق');
    expect(await ok(files, { locale: 'en' })).toContain('QAR 125.00|125.00|QAR 0.05');
  });

  it('t reads the locale file, shows a missing key as itself, and picks the language', async () => {
    const files = { 'sections/main.liquid': "{{ 'cart.title' | t }}|{{ 'no.such.key' | t }}" };
    expect(await ok(files, { locale: 'ar' })).toContain('السلة|no.such.key');
    expect(await ok(files, { locale: 'en' })).toContain('Cart|no.such.key');
  });

  it('asset_url, stylesheet_tag and script_tag point at the version folder', async () => {
    const html = await ok(
      { 'sections/main.liquid': "{{ 'theme.css' | asset_url }}|{{ 'theme.css' | asset_url | stylesheet_tag }}|{{ 'a/../../b.js' | asset_url | script_tag }}" },
      { themeVersionId: 'tv_77' },
    );
    expect(html).toContain('/assets/tv_77/theme.css|<link rel="stylesheet" href="/assets/tv_77/theme.css">|<script src="/assets/tv_77/a/b.js" defer></script>');
  });

  it('within and link_to build collection-scoped links', async () => {
    const html = await ok({ 'sections/main.liquid': "{{ '/products/p' | within: collections['x'] }}|{{ 'Go' | link_to: '/cart' }}" });
    expect(html).toContain('/collections/x/products/p|<a href="/cart">Go</a>');
  });

  it('default_pagination links the other pages and marks the current one', async () => {
    const html = await ok(
      { 'sections/main.liquid': "{% paginate collections['x'].products by 12 %}{{ paginate | default_pagination }}{% endpaginate %}" },
      { query: { page: '2' }, path: '/collections/x' },
    );
    expect(html).toContain('href="/collections/x?page=1"');
    expect(html).toContain('<span aria-current="page">2</span>');
    expect(html).toContain('href="/collections/x?page=3"');
  });

  it('form writes a post form with a type field and refuses an unknown type', async () => {
    const html = await ok({ 'sections/main.liquid': "{% form 'cart_add', product %}<button>go</button>{% endform %}" });
    expect(html).toContain('<form method="post" action="/cart/add"');
    expect(html).toContain('name="form_type" value="cart_add"');
    expect(html).toContain('</form>');
    // The form says which product it adds (the gate's b7 reads it); a form of nothing, or of another type, says none.
    const onProduct = await ok({ 'sections/main.liquid': "{% form 'cart_add', product %}{% endform %}" }, { template: 'product', handle: 'product-3' });
    expect(onProduct).toContain('<form method="post" action="/cart/add" data-form-type="cart_add" data-product-handle="product-3">');
    expect(await ok({ 'sections/main.liquid': "{% form 'cart_add' %}{% endform %}{% form 'contact', product %}{% endform %}" })).not.toContain('data-product-handle');
    const bad = await pool.render(renderRequest(themeFiles({ 'sections/main.liquid': "{% form 'nope' %}{% endform %}" })));
    expect(bad.ok).toBe(false);
  });

  // A build's generated picture is named before its version exists: left as written it is a 404 in the gate's browser
  // and a build lost to it.
  it("an image setting that names the theme's own file is drawn from the version on show", async () => {
    const request = renderRequest(
      themeFiles({
        'templates/index.json': ONE_MAIN({ pic: { src: '/assets/hero.jpg', alt: 'A', width: 800, height: 600 }, kept: { src: '/assets/0000/old.jpg' } }),
        'sections/main.liquid': section(
          '[{{ section.settings.pic | image_url: width: 400 }}][{{ section.settings.kept.src }}]',
          JSON.stringify({ name: 'S', settings: [{ type: 'image_picker', id: 'pic', label: 'P' }, { type: 'image_picker', id: 'kept', label: 'K' }] }),
        ),
      }),
    );
    const result = await pool.render(request);
    if (!result.ok) throw new Error(JSON.stringify(result.failure));
    expect(result.html).toContain(`[/assets/${request.themeVersionId}/hero.jpg?width=400]`);
    expect(result.html).toContain('[/assets/0000/old.jpg]');
  });

  // An unrounded percent reached a sale badge («خصم 18.867924528301888%»): here division keeps its fraction (unlike
  // Shopify's whole-number division, which JavaScript's one number type cannot copy), so what a visitor reads is rounded.
  it('divided_by keeps the fraction, and a figure a visitor reads is rounded down by the theme', async () => {
    const html = await ok({ 'sections/main.liquid': '[{{ 5300 | minus: 4300 | times: 100 | divided_by: 5300 | floor }}][{{ 7 | divided_by: 2 }}]' });
    expect(html).toContain('[18][3.5]');
  });

  it('no division in a shipped theme reaches the page unrounded', async () => {
    const root = new URL('../../themes/', import.meta.url);
    const loose: string[] = [];
    for (const entry of await readdir(root, { recursive: true })) {
      if (!entry.endsWith('.liquid')) continue;
      const text = await readFile(new URL(entry.replaceAll('\\', '/'), root), 'utf8');
      for (const match of text.matchAll(/divided_by:\s*[^|%}]+(\|\s*(\w+))?/gu)) {
        if (!['floor', 'round', 'ceil'].includes(match[2] ?? '')) loose.push(`${entry}: ${match[0].trim()}`);
      }
    }
    expect(loose).toEqual([]);
  });

  it('render passes a false argument through as a value', async () => {
    const html = await ok({ 'sections/main.liquid': "{% render 's', collection: false %}", 'snippets/s.liquid': '{% if collection %}Y{% else %}N{% endif %}' });
    expect(html).toContain('N');
  });
});
