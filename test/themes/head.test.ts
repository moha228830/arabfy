// THM-16 (spec 11.3): the head of a product page is written by the engine, not
// the theme: the title and description (the catalog's search-engine fields when
// the merchant wrote them, the product's own otherwise), the canonical address,
// the data a link preview reads (Open Graph and Twitter, with the picture, the
// address and the price), and nothing a visitor typed unescaped.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildContentForHeader, type HeadInput, type HeadSubject } from '../../src/modules/themes/application/storefront/head.ts';
import { createCatalogRig, type CatalogRig } from '../catalog/kit.ts';
import { account, admin, adminActor, confirmEmail, ownerActor } from '../stores/kit.ts';
import type { Actor, Principal } from '../../src/kernel/actor.ts';
import { seedProduct, seedVersion } from './db-seed.ts';
import { baseThemeFiles, previewHost, startHarness, storeHost, URLS, type Harness } from './storefront-kit.ts';

let rig: CatalogRig;
let h: Harness;
let counter = 0;

beforeAll(async () => {
  rig = await createCatalogRig();
  h = await startHarness({ database: rig.stores.td });
});

afterAll(async () => {
  await h.close();
  await rig.stores.td.drop();
});

interface Shop {
  readonly id: string;
  readonly subdomain: string;
  readonly host: string;
  readonly owner: Actor;
}

/** A store made through createStore (so it has its profile), with the base theme published. */
async function shop(options: { locale?: 'ar' | 'en'; currency?: string; name?: string } = {}): Promise<Shop> {
  counter += 1;
  const owner = account();
  await confirmEmail(rig.stores, owner);
  const subdomain = `head-${counter}-${Math.random().toString(36).slice(2, 6)}`;
  const store = await rig.stores.service.createStore(owner, {
    name: options.name ?? 'Sunrise',
    subdomain,
    currency: options.currency ?? 'SAR',
    locale: options.locale ?? 'en',
  });
  await seedVersion(rig.stores.td, store.id, { final: 'published', files: await baseThemeFiles() });
  // Approved, as a store is before it is shown to the public: no noindex on its pages.
  await rig.stores.service.approveStore(adminActor(admin(), store.id));
  const principal: Principal = owner;
  return { id: store.id, subdomain, host: storeHost(subdomain), owner: ownerActor(principal, store.id) };
}

const metaOf = (html: string, key: string): string | undefined => {
  const match = new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)">`, 'u').exec(html);
  return match?.[1];
};

describe('THM-16: the head of a product page', () => {
  it('has the title, the description, the preview data and the canonical address, from the catalog fields', async () => {
    const s = await shop();
    await seedProduct(rig.stores.td, s.id, {
      handle: 'desk-lamp',
      titleEn: 'Desk Lamp',
      descriptionEn: 'A lamp for a desk.',
      seoTitleEn: 'The Best Desk Lamp',
      seoDescriptionEn: 'Light your desk with this lamp.',
      images: [{ src: '/sample-media/lamp.png' }],
      variants: [{ price: 12_500 }],
    });
    const res = await h.get(s.host, '/products/desk-lamp');
    expect(res.statusCode).toBe(200);
    const url = `http://${s.host}/products/desk-lamp`;
    expect(res.body).toContain('<html lang="en" dir="ltr">');
    expect(res.body).toContain('<title>The Best Desk Lamp | Sunrise</title>');
    expect(metaOf(res.body, 'description')).toBe('Light your desk with this lamp.');
    expect(res.body).toContain(`<link rel="canonical" href="${url}">`);
    expect(metaOf(res.body, 'og:title')).toBe('The Best Desk Lamp');
    expect(metaOf(res.body, 'og:description')).toBe('Light your desk with this lamp.');
    expect(metaOf(res.body, 'og:type')).toBe('product');
    expect(metaOf(res.body, 'og:url')).toBe(url);
    expect(metaOf(res.body, 'og:image')).toBe(`http://${s.host}/sample-media/lamp.png`);
    expect(metaOf(res.body, 'og:site_name')).toBe('Sunrise');
    expect(metaOf(res.body, 'og:locale')).toBe('en_US');
    expect(metaOf(res.body, 'twitter:card')).toBe('summary_large_image');
    expect(metaOf(res.body, 'twitter:title')).toBe('The Best Desk Lamp');
    expect(metaOf(res.body, 'twitter:description')).toBe('Light your desk with this lamp.');
    expect(metaOf(res.body, 'twitter:image')).toBe(`http://${s.host}/sample-media/lamp.png`);
    expect(metaOf(res.body, 'product:price:amount')).toBe('125.00');
    expect(metaOf(res.body, 'product:price:currency')).toBe('SAR');
    expect(res.body).not.toContain('noindex');
    // It is in the head, once each.
    const head = res.body.slice(0, res.body.indexOf('</head>'));
    for (const needle of ['<title>', 'rel="canonical"', 'property="og:url"', 'property="product:price:amount"', 'name="twitter:card"']) {
      expect(head.split(needle).length - 1, needle).toBe(1);
    }
  });

  it('takes the title and the description of the product when the merchant wrote none for search engines', async () => {
    const s = await shop();
    await seedProduct(rig.stores.td, s.id, { handle: 'plain', titleEn: 'Plain Mug', descriptionEn: 'A mug.\n\nSimple   and white.', variants: [{ price: 4_000 }] });
    const res = await h.get(s.host, '/products/plain');
    expect(res.body).toContain('<title>Plain Mug | Sunrise</title>');
    expect(metaOf(res.body, 'description')).toBe('A mug. Simple and white.');
    expect(metaOf(res.body, 'og:title')).toBe('Plain Mug');
    expect(metaOf(res.body, 'twitter:description')).toBe('A mug. Simple and white.');
  });

  it('uses the language of the store: Arabic search-engine fields, an Arabic locale, and the other language where one is empty', async () => {
    const s = await shop({ locale: 'ar', name: 'شمس' });
    await seedProduct(rig.stores.td, s.id, {
      handle: 'lamp-ar',
      titleAr: 'مصباح مكتب',
      titleEn: 'Desk Lamp',
      seoTitleAr: 'أفضل مصباح',
      seoDescriptionEn: 'English words only',
      variants: [{ price: 9_900 }],
    });
    const res = await h.get(s.host, '/products/lamp-ar');
    expect(res.body).toContain('<html lang="ar" dir="rtl">');
    expect(res.body).toContain('<title>أفضل مصباح | شمس</title>');
    expect(metaOf(res.body, 'og:locale')).toBe('ar_AR');
    // No Arabic description of any kind: the English one is better than none.
    expect(metaOf(res.body, 'description')).toBe('English words only');
  });

  it('cuts the description at 160 characters, with the search-engine one first', async () => {
    const s = await shop();
    await seedProduct(rig.stores.td, s.id, { handle: 'long', descriptionEn: 'x'.repeat(400), seoDescriptionEn: 'y'.repeat(300), variants: [{}] });
    const res = await h.get(s.host, '/products/long');
    expect(metaOf(res.body, 'description')).toBe('y'.repeat(160));
    expect(metaOf(res.body, 'og:description')).toBe('y'.repeat(160));
  });

  it('writes what the merchant typed as text: quotes, tags and entities can not leave their attribute', async () => {
    const s = await shop({ name: 'A "B" <i>C</i>' });
    await seedProduct(rig.stores.td, s.id, {
      handle: 'evil',
      titleEn: 'x',
      seoTitleEn: '"><script>alert(1)</script>',
      seoDescriptionEn: '" onload="alert(1)" x="',
      variants: [{}],
    });
    const res = await h.get(s.host, '/products/evil');
    const head = res.body.slice(0, res.body.indexOf('</head>'));
    expect(head).not.toContain('<script>');
    expect(head).not.toContain('<i>');
    expect(head).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(head).toContain('content="&quot; onload=&quot;alert(1)&quot; x=&quot;"');
  });

  it('shows the lowest price of the product, in the currency of the store, with the digits of that currency', async () => {
    const kwd = await shop({ currency: 'KWD' });
    await seedProduct(rig.stores.td, kwd.id, { handle: 'tiered', variants: [{ price: 2_500 }, { price: 1_500 }, { price: 9_000 }] });
    const res = await h.get(kwd.host, '/products/tiered');
    expect(metaOf(res.body, 'product:price:amount')).toBe('1.500');
    expect(metaOf(res.body, 'product:price:currency')).toBe('KWD');
  });

  it('has no picture tags for a product without a picture, and refuses a picture from outside the platform', async () => {
    const s = await shop();
    await seedProduct(rig.stores.td, s.id, { handle: 'bare', variants: [{}] });
    const bare = await h.get(s.host, '/products/bare');
    expect(bare.body).not.toContain('og:image');
    expect(bare.body).not.toContain('twitter:image');
    expect(metaOf(bare.body, 'twitter:card')).toBe('summary');

    await seedProduct(rig.stores.td, s.id, { handle: 'foreign', images: [{ src: 'https://evil.test/x.png' }], variants: [{}] });
    const foreign = await h.get(s.host, '/products/foreign');
    const foreignHead = foreign.body.slice(0, foreign.body.indexOf('</head>'));
    expect(foreignHead).not.toContain('evil.test');
    expect(foreignHead).not.toContain('og:image');
  });

  it('accepts the address of a picture on the media host of the platform', async () => {
    const s = await shop();
    const src = `http://media.${URLS.storesDomain}/${s.id}/00000000-0000-4000-8000-000000000001.png`;
    await seedProduct(rig.stores.td, s.id, { handle: 'hosted', images: [{ src }], variants: [{}] });
    const res = await h.get(s.host, '/products/hosted');
    expect(metaOf(res.body, 'og:image')).toBe(src);
    expect(metaOf(res.body, 'twitter:image')).toBe(src);
  });

  it('reads the search-engine fields the catalog wrote, through the use case', async () => {
    const s = await shop();
    const draft = await rig.catalog.createProduct(s.owner, { titleEn: 'Catalog Lamp', handle: 'catalog-lamp', seoTitleEn: 'From the catalog', seoDescriptionEn: 'Written by the merchant' });
    await rig.catalog.generateVariants(s.owner, draft.id, { priceMinor: '7500' });
    await rig.catalog.publishProduct(s.owner, draft.id);
    const res = await h.get(s.host, '/products/catalog-lamp');
    expect(res.body).toContain('<title>From the catalog | Sunrise</title>');
    expect(metaOf(res.body, 'description')).toBe('Written by the merchant');
    expect(metaOf(res.body, 'product:price:amount')).toBe('75.00');
  });

  it('keeps the canonical address on the store, and says noindex, on a preview address', async () => {
    const s = await shop();
    await seedProduct(rig.stores.td, s.id, { handle: 'previewed', variants: [{}] });
    const versionId = await seedVersion(rig.stores.td, s.id, { files: await baseThemeFiles() });
    const { token } = await h.previews.create({ storeId: s.id, versionId });
    const res = await h.get(previewHost(token, s.subdomain), '/products/previewed');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(`<link rel="canonical" href="http://${s.host}/products/previewed">`);
    expect(metaOf(res.body, 'og:url')).toBe(`http://${s.host}/products/previewed`);
    expect(metaOf(res.body, 'robots')).toBe('noindex');
  });

  it('is the same page, with the product own canonical address, when the product is reached from a collection', async () => {
    const s = await shop();
    await seedProduct(rig.stores.td, s.id, { handle: 'from-shelf', titleEn: 'From The Shelf', variants: [{}] });
    const res = await h.get(s.host, '/collections/all/products/from-shelf');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('From The Shelf');
    expect(res.body).toContain(`<link rel="canonical" href="http://${s.host}/products/from-shelf">`);
    expect(metaOf(res.body, 'og:url')).toBe(`http://${s.host}/products/from-shelf`);
  });

  it('puts no product data on a page that is not a product', async () => {
    const s = await shop();
    await seedProduct(rig.stores.td, s.id, { handle: 'someone', variants: [{ price: 1_000 }] });
    for (const path of ['/', '/collections/all', '/nowhere', '/products/missing']) {
      const res = await h.get(s.host, path);
      expect(res.body, path).not.toContain('product:price');
      expect(metaOf(res.body, 'og:type'), path).toBe('website');
    }
    expect((await h.get(s.host, '/products/missing')).statusCode).toBe(404);
  });
});

const SUBJECT: HeadSubject = { title: 'Oud', description: 'About oud', imageSrc: undefined, kind: 'product', price: { amount: '12500', currency: 'QAR' } };
const BASE: HeadInput = { urls: URLS, subdomain: 'alpha', locale: 'en', shopName: 'Alpha', path: '/products/oud', subject: SUBJECT, noindex: false };

describe('THM-16: the head, as written', () => {
  it('prices a product by the digits of its currency, and says nothing of a price it was not given', () => {
    expect(buildContentForHeader(BASE)).toContain('<meta property="product:price:amount" content="125.00">');
    expect(buildContentForHeader(BASE)).toContain('<meta property="product:price:currency" content="QAR">');
    const kwd = buildContentForHeader({ ...BASE, subject: { ...SUBJECT, price: { amount: '1500', currency: 'KWD' } } });
    expect(kwd).toContain('content="1.500"');
    const small = buildContentForHeader({ ...BASE, subject: { ...SUBJECT, price: { amount: '5', currency: 'SAR' } } });
    expect(small).toContain('content="0.05"');
    expect(buildContentForHeader({ ...BASE, subject: { ...SUBJECT, price: undefined } })).not.toContain('product:price');
    expect(buildContentForHeader({ ...BASE, subject: { ...SUBJECT, kind: 'website' } })).not.toContain('product:price');
  });

  it('leaves out a price that is not a number or a currency it does not know', () => {
    expect(buildContentForHeader({ ...BASE, subject: { ...SUBJECT, price: { amount: '12.5', currency: 'QAR' } } })).not.toContain('product:price');
    expect(buildContentForHeader({ ...BASE, subject: { ...SUBJECT, price: { amount: '100', currency: 'XXX' } } })).not.toContain('product:price');
  });
});
