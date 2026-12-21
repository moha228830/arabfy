// The store's languages reach the shopper (spec 11.3, 11.6, decision of the second wave of completion):
// `?lang=` names the language of a page, limited to the store's enabled locales; the page, its `<html lang dir>`,
// its locale file, its store texts and its links follow it; a store with one language shows no switcher and
// ignores `?lang`; and the page cache never answers one language with the other.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedProduct, seedStore, seedVersion } from './db-seed.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

const THEMES_ROOT = fileURLToPath(new URL('../../themes/', import.meta.url));
const THEMES = ['base', 'restaurant', 'boutique'] as const;

async function filesOf(theme: string): Promise<Record<string, string>> {
  const root = join(THEMES_ROOT, theme);
  const files: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(liquid|json|css|js)$/u.test(entry.name)) files[relative(root, path).split(sep).join('/')] = await readFile(path, 'utf8');
    }
  }
  await walk(root);
  return files;
}

let h: Harness;

async function seed(subdomain: string, theme: string, options: { readonly locales?: readonly string[]; readonly primaryLocale?: string } = {}): Promise<string> {
  const store = await seedStore(h.td, subdomain, { nameAr: 'متجر الورد', nameEn: 'Rose Shop', currency: 'QAR', ...options });
  await h.td.admin.query(`UPDATE store_profile SET description_ar = 'وصف المتجر بالعربية', description_en = 'The shop description in English' WHERE store_id = $1`, [store.id]);
  await h.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [store.id]);
  await seedVersion(h.td, store.id, { final: 'published', files: await filesOf(theme) });
  await seedProduct(h.td, store.id, { handle: 'oud', titleAr: 'عود فاخر', titleEn: 'Fine Oud', variants: [{ price: 12_500 }] });
  await seedProduct(h.td, store.id, { handle: 'ward', titleAr: 'وردة بلا ترجمة', titleEn: '', variants: [{ price: 500 }] });
  return storeHost(subdomain);
}

beforeAll(async () => {
  h = await startHarness({ pageCacheBytes: 8 * 1024 * 1024 });
});
afterAll(async () => {
  await h.close();
});

const htmlTag = (body: string): string => /<html[^>]*>/u.exec(body)?.[0] ?? '';
const switcher = (body: string): string => /<nav class="lang-switch"[\s\S]*?<\/nav>/u.exec(body)?.[0] ?? '';

describe.each(THEMES)('the %s theme, in the store\'s two languages', (theme) => {
  let host = '';
  beforeAll(async () => {
    host = await seed(`two-${theme}`, theme);
  });

  it('serves the primary language without a query, Arabic and right to left', async () => {
    const res = await h.get(host, '/');
    expect(res.statusCode).toBe(200);
    expect(htmlTag(res.body)).toBe('<html lang="ar" dir="rtl">');
    expect(res.body).toContain('وصف المتجر بالعربية');
    expect(res.body).not.toContain('The shop description in English');
  });

  it('serves English, left to right, with its locale file, its shop name and description, when asked with ?lang=en', async () => {
    const res = await h.get(host, '/?lang=en');
    expect(res.statusCode).toBe(200);
    expect(htmlTag(res.body)).toBe('<html lang="en" dir="ltr">');
    expect(res.body).toContain('The shop description in English');
    expect(res.body).toContain('Rose Shop');
    expect(res.body).not.toContain('وصف المتجر بالعربية');
    expect(res.body).toContain('>Collections<');
    expect(res.body).toMatch(/<title>[^<]*Rose Shop/u);
  });

  it('shows a product title in the page\'s language, and falls back to the other when it has none', async () => {
    const en = await h.get(host, '/products/oud?lang=en');
    expect(en.body).toContain('Fine Oud');
    expect(en.body).not.toContain('عود فاخر');
    const ar = await h.get(host, '/products/oud');
    expect(ar.body).toContain('عود فاخر');
    const fallback = await h.get(host, '/products/ward?lang=en');
    expect(fallback.body).toContain('وردة بلا ترجمة');
  });

  it('has a language switcher in the header that names the other language and keeps the page', async () => {
    const ar = switcher((await h.get(host, '/products/oud')).body);
    expect(ar).toContain('href="/products/oud?lang=en"');
    expect(ar).toContain('hreflang="en"');
    expect(ar).not.toContain('lang=ar');
    const en = switcher((await h.get(host, '/products/oud?lang=en')).body);
    expect(en).toContain('href="/products/oud?lang=ar"');
    expect(en).toContain('hreflang="ar"');
  });

  it('carries the language on its links and forms, and not on the primary language\'s', async () => {
    const en = (await h.get(host, '/products/oud?lang=en')).body;
    expect(en).toContain('href="/cart?lang=en"');
    expect(en).toContain('href="/collections?lang=en"');
    expect(en).toMatch(/<form[^>]*action="\/search"[^>]*>(?:(?!<\/form>)[\s\S])*<input type="hidden" name="lang" value="en"><\/form>/u);
    expect(en).toMatch(/<form method="post" action="\/cart\/add"[^>]*>(?:(?!<\/form>)[\s\S])*<input type="hidden" name="lang" value="en"><\/form>/u);
    // The search box stays the first input of its form.
    expect(en).toMatch(/<form class="header__search"[^>]*>\s*<label[^>]*>[^<]*<\/label>\s*<input id="header-search"/u);
    expect(en).not.toMatch(/href="\/assets\/[^"]*lang=/u);
    const ar = (await h.get(host, '/products/oud')).body;
    expect(ar).toContain('href="/cart"');
    expect(ar).not.toContain('<input type="hidden" name="lang" value="en">');
  });

  it('says both languages in the head, and the page\'s own address as canonical', async () => {
    const en = (await h.get(host, '/products/oud?lang=en')).body;
    expect(en).toMatch(/<link rel="alternate" hreflang="ar" href="[^"]*\/products\/oud">/u);
    expect(en).toMatch(/<link rel="alternate" hreflang="en" href="[^"]*\/products\/oud\?lang=en">/u);
    expect(en).toMatch(/<link rel="canonical" href="[^"]*\/products\/oud\?lang=en">/u);
  });
});

describe('a store with one language', () => {
  let host = '';
  beforeAll(async () => {
    host = await seed('mono', 'base', { locales: ['ar'] });
  });

  it('shows no switcher', async () => {
    expect(switcher((await h.get(host, '/')).body)).toBe('');
  });

  it('ignores ?lang for a language it has not enabled, and shares the page with the plain address', async () => {
    const plain = await h.get(host, '/');
    const asked = await h.get(host, '/?lang=en');
    expect(htmlTag(asked.body)).toBe('<html lang="ar" dir="rtl">');
    expect(asked.body).toBe(plain.body);
    const rendered = h.calls.renders;
    await h.get(host, '/?lang=en');
    await h.get(host, '/?lang=fr');
    expect(h.calls.renders).toBe(rendered);
    expect(asked.body).not.toContain('name="lang"');
  });
});

describe('a store whose primary language is English', () => {
  it('serves English by default and Arabic on ?lang=ar', async () => {
    const host = await seed('en-first', 'base', { locales: ['en', 'ar'], primaryLocale: 'en' });
    expect(htmlTag((await h.get(host, '/')).body)).toBe('<html lang="en" dir="ltr">');
    expect(htmlTag((await h.get(host, '/?lang=ar')).body)).toBe('<html lang="ar" dir="rtl">');
    expect(htmlTag((await h.get(host, '/?lang=ZZ')).body)).toBe('<html lang="en" dir="ltr">');
  });
});

describe('the page cache is keyed on the language', () => {
  it('never serves one language for the other, whichever was cached first', async () => {
    const host = await seed('cached', 'base');
    const enFirst = await h.get(host, '/?lang=en');
    const arAfter = await h.get(host, '/');
    expect(htmlTag(enFirst.body)).toContain('lang="en"');
    expect(htmlTag(arAfter.body)).toContain('lang="ar"');
    // Both are kept now: asking again renders nothing, and each answer is still its own language.
    const rendered = h.calls.renders;
    expect(htmlTag((await h.get(host, '/?lang=en')).body)).toContain('lang="en"');
    expect(htmlTag((await h.get(host, '/')).body)).toContain('lang="ar"');
    expect(h.calls.renders).toBe(rendered);
    expect((await h.get(host, '/?lang=en')).headers['etag']).not.toBe((await h.get(host, '/')).headers['etag']);
  });
});
