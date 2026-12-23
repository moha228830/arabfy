// Audit items 5, 14 and 21 for the three starter themes (base, restaurant, boutique): nothing in them belongs to
// another merchant, a contact form reaches the forms door and says it was sent, a product with no picture and an
// empty search each look finished. The real renderer, the real theme files, a fake store.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Locale } from '../../src/modules/themes/domain/contract.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);
const NAMES = ['base', 'restaurant', 'boutique'] as const;
// What the base theme once said about a perfume shop in Qatar, and what a theme may never claim for a store it knows nothing of.
const FOREIGN = /قطر|عطور|عطر|عود|Qatar|perfume|fragrance|\boud\b|Doha/iu;

async function load(name: string): Promise<ThemeSource> {
  const root = fileURLToPath(new URL(`../../themes/${name}/`, import.meta.url));
  const files: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(liquid|json)$/u.test(entry.name)) files[relative(root, path).split(sep).join('/')] = await readFile(path, 'utf8');
    }
  }
  await walk(root);
  return files;
}

const themes: Record<string, ThemeSource> = {};
let pool: RenderPool;
beforeAll(async () => {
  for (const name of NAMES) themes[name] = await load(name);
  pool = createRenderPool({ size: 2, dataModule: FAKE });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

async function render(name: string, locale: Locale, options: { template?: string; handle?: string; path?: string; query?: Record<string, string>; store?: string } = {}): Promise<string> {
  const result = await pool.render(
    renderRequest(themes[name] ?? {}, {
      themeVersionId: `tv_${name}_${options.store ?? 'fake'}`,
      template: options.template ?? 'index',
      handle: options.handle,
      path: options.path ?? '/',
      query: options.query ?? {},
      locale,
      data: { kind: 'store', storeId: options.store ?? 'fake' },
    }),
  );
  if (!result.ok) throw new Error(`failed: ${JSON.stringify(result.failure)}`);
  return result.html;
}

const section = (html: string, cls: string): string => new RegExp(`<section class="${cls}[^"]*"[\\s\\S]*?</section>`, 'u').exec(html)?.[0] ?? '';

describe.each(NAMES)('%s: no fixed content of another merchant (item 5)', (name) => {
  it.each(['ar', 'en'] as const)('says nothing of perfume or Qatar in %s, whatever the store', async (locale) => {
    for (const store of ['fake', 'bare', 'described']) {
      const html = await render(name, locale, { store });
      const visible = html.replaceAll(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gu, '');
      expect(visible, `${name}/${locale}/${store}`).not.toMatch(FOREIGN);
    }
  });

  it.each(['ar', 'en'] as const)('greets with the store\'s name in the hero (%s)', async (locale) => {
    const hero = section(await render(name, locale), 'hero');
    expect(hero).toContain(locale === 'ar' ? 'متجر' : 'Fake Shop');
  });

  it('shows the store\'s own description in the hero when it has one, and a neutral line when it has not', async () => {
    expect(section(await render(name, 'en', { store: 'described' }), 'hero')).toContain('We sell hand-made soap.');
    const plain = section(await render(name, 'en', { store: 'bare' }), 'hero');
    expect(plain).not.toContain('hand-made soap');
    expect(plain).toContain('hero__text');
  });

  it('writes a footer tagline only when the merchant set one', async () => {
    const footer = (await render(name, 'en')).match(/<footer[\s\S]*?<\/footer>/u)?.[0] ?? '';
    expect(footer).not.toMatch(/footer__brand[\s\S]*<p class="muted">\s*<\/p>/u);
    expect(footer).not.toMatch(FOREIGN);
  });
});

describe.each(NAMES)('%s: the contact form (item 14)', (name) => {
  it.each(['ar', 'en'] as const)('is on the home page and posts to the forms door with the fields the door reads (%s)', async (locale) => {
    const html = await render(name, locale);
    const form = /<form[^>]*data-form-type="contact"[\s\S]*?<\/form>/u.exec(html)?.[0] ?? '';
    expect(form).toContain('action="/contact"');
    for (const field of ['name', 'email', 'phone', 'message']) expect(form, field).toMatch(new RegExp(`name="${field}"`, 'u'));
    expect(form).toContain('name="return_to" value="/"');
    expect(form).toContain('name="website_url"');
    expect(form).toMatch(/<textarea[^>]*name="message"[^>]*required|<textarea[^>]*required[^>]*name="message"/u);
    expect(form).not.toContain('role="status"');
  });

  it.each([['ar', 'تم إرسال رسالتك'], ['en', 'Your message was sent']] as const)('says it was sent after the door sent the shopper back (%s)', async (locale, text) => {
    const html = await render(name, locale, { query: { form: 'contact', sent: '1' } });
    expect(html).toContain(text);
    expect(html).toMatch(/role="status"/u);
  });

  it('is on a page whose template is page.contact too', async () => {
    const html = await render(name, 'en', { template: 'page.contact', handle: 'about', path: '/pages/about' });
    expect(html).toContain('data-form-type="contact"');
    expect(html).toContain('name="return_to" value="/pages/about"');
  });
});

describe.each(NAMES)('%s: a product without a picture and an empty search (item 21)', (name) => {
  it('draws the same placeholder on the card and on the product page', async () => {
    const list = await render(name, 'en', { store: 'nopics', template: 'collection', handle: 'all', path: '/collections/all' });
    expect(list).toMatch(/<div class="card__media">\s*(<a [^>]*>\s*)?<svg class="placeholder"/u);
    const page = await render(name, 'en', { store: 'nopics', template: 'product', handle: 'product-1', path: '/products/product-1' });
    expect(page).toMatch(/<div class="(product__image|gallery__slide)"[^>]*>\s*<svg class="placeholder"/u);
  });

  it('draws no placeholder where there is a picture', async () => {
    expect(await render(name, 'en', { template: 'collection', handle: 'all', path: '/collections/all' })).not.toContain('class="placeholder"');
  });

  it.each([['ar', 'ابحث في المتجر'], ['en', 'Search the shop']] as const)('hints at what to type in the header and the search page (%s)', async (locale, hint) => {
    const home = await render(name, locale);
    expect(home).toMatch(new RegExp(`id="header-search"[^>]*placeholder="${hint}"`, 'u'));
    const search = await render(name, locale, { template: 'search', path: '/search' });
    expect(search).toMatch(new RegExp(`name="q"[^>]*placeholder="${hint}"`, 'u'));
  });
});
