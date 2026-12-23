// EDT-9 (spec 11.4.1): the preview address shows the store's real published data AND what the AI suggested
// (rows it made, still drafts the merchant has not approved), each marked «مقترح» / "Suggested". The store
// address never shows them, whatever the request, and no entry of the store's page cache holds one.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedBuildJob, seedCollection, seedPage, seedProduct, seedVersion, type SeededStore } from './db-seed.ts';
import { baseThemeFiles, previewHost, startHarness, storeHost, type Harness } from './storefront-kit.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';

let h: Harness;
let store: SeededStore & { versionId: string };
let token: string;
let ownToken: string;

const SUGGESTED = 'Suggested musk';
const MERCHANT_DRAFT = 'Merchant draft only';
const preview = (path: string, headers?: Record<string, string>) => h.get(previewHost(token, 'alpha-shop'), path, headers);
const live = (path: string, headers?: Record<string, string>) => h.get(storeHost('alpha-shop'), path, headers);

/** A theme that draws its own badge from `product.suggested`: the engine must then add none. */
async function themeWithOwnBadge(): Promise<ThemeSource> {
  const files = await baseThemeFiles();
  const card = files['snippets/product-card.liquid'] ?? '';
  return { ...files, 'snippets/product-card.liquid': `${card}{% if product.suggested %}<i class="own-badge">OWN-BADGE</i>{% endif %}` };
}

beforeAll(async () => {
  h = await startHarness({ pageCacheBytes: 1_000_000, cart: true });
  store = await h.seedLiveStore('alpha-shop');
  const job = await seedBuildJob(h.td, store.id);
  const published = await seedProduct(h.td, store.id, { handle: 'oud', titleEn: 'Real oud', titleAr: 'عود حقيقي' });
  await seedProduct(h.td, store.id, { handle: 'ai-musk', status: 'draft', createdByJob: job, titleEn: SUGGESTED, titleAr: 'مسك مقترح من الذكاء' });
  await seedProduct(h.td, store.id, { handle: 'my-draft', status: 'draft', titleEn: MERCHANT_DRAFT });
  await seedCollection(h.td, store.id, { handle: 'real-coll', productIds: [published.id] });
  await seedCollection(h.td, store.id, { handle: 'ai-coll', status: 'draft', createdByJob: job, titleEn: 'AI collection' });
  await seedPage(h.td, store.id, { handle: 'ai-page', status: 'draft', createdByJob: job });
  await seedPage(h.td, store.id, { handle: 'my-page', status: 'draft' });
  const draftId = await seedVersion(h.td, store.id, { final: 'draft', files: await baseThemeFiles() });
  token = (await h.previews.create({ storeId: store.id, versionId: draftId })).token;
  const ownVersionId = await seedVersion(h.td, store.id, { final: 'draft', files: await themeWithOwnBadge() });
  ownToken = (await h.previews.create({ storeId: store.id, versionId: ownVersionId })).token;
});
afterAll(async () => {
  await h.close();
});

describe('the preview address', () => {
  it('lists the real products and the AI suggestions together, the suggestion marked, never a merchant draft', async () => {
    const page = (await preview('/collections/all?lang=en')).body;
    expect(page).toContain('Real oud');
    expect(page).toContain(SUGGESTED);
    expect(page).toContain('Suggested · ');
    expect(page).not.toContain(MERCHANT_DRAFT);
    // The mark is in the card's visible title; its aria-labels repeat the title for screen readers.
    expect(page.match(/>Suggested · /gu)).toHaveLength(1);
  });

  it('marks it in Arabic on an Arabic page', async () => {
    expect((await preview('/collections/all')).body).toContain('مقترح · مسك مقترح من الذكاء');
  });

  it('opens a suggested product, collection and page, and not what the merchant left as a draft', async () => {
    expect((await preview('/products/ai-musk?lang=en')).body).toContain(SUGGESTED);
    expect((await preview('/collections/ai-coll?lang=en')).statusCode).toBe(200);
    expect((await preview('/pages/ai-page')).statusCode).toBe(200);
    expect((await preview('/products/my-draft')).statusCode).toBe(404);
    expect((await preview('/pages/my-page')).statusCode).toBe(404);
  });

  it('never lists a merchant draft in a list of collections either', async () => {
    expect((await preview('/collections?lang=en')).body).not.toContain(MERCHANT_DRAFT);
  });

  it('is never kept: private, no-store, no validator', async () => {
    const res = await preview('/collections/all');
    expect(res.headers['cache-control']).toMatch(/no-store/u);
    expect(res.headers['etag']).toBeUndefined();
  });

  it('gives a theme the flag, and adds no badge of its own to a theme that draws one', async () => {
    const res = await h.get(previewHost(ownToken, 'alpha-shop'), '/collections/all?lang=en');
    expect(res.body).toContain('OWN-BADGE');
    expect(res.body).toContain(SUGGESTED);
    expect(res.body).not.toContain('Suggested · ');
  });

  it('asks the data source for suggestions, and only on a preview address', async () => {
    await preview('/');
    expect(h.calls.renderRequests.at(-1)?.data).toMatchObject({ kind: 'store', suggestions: true });
    await live('/');
    expect(h.calls.renderRequests.at(-1)?.data).not.toHaveProperty('suggestions', true);
  });
});

describe('the store address', () => {
  it('never shows a suggestion, even right after a preview drew one and with the page cache on', async () => {
    await preview('/collections/all?lang=en');
    for (const query of ['', '?lang=en', '?preview=1', '?suggestions=1&lang=en', '?suggested=true']) {
      const page = (await live(`/collections/all${query}`)).body;
      expect(page).toContain(query.includes('lang=en') ? 'Real oud' : 'عود حقيقي');
      expect(page).not.toContain(SUGGESTED);
      expect(page).not.toContain('مسك مقترح');
      expect(page).not.toContain('Suggested · ');
    }
  });

  it('does not open a suggested product, collection or page, nor a merchant draft, on any header it is sent', async () => {
    const headers: readonly Record<string, string>[] = [{}, { 'x-preview': '1' }, { 'x-arabfy-preview': 'true' }, { cookie: 'preview=1' }, { referer: `http://${previewHost(token, 'alpha-shop')}/` }];
    for (const extra of headers) {
      for (const path of ['/products/ai-musk', '/collections/ai-coll', '/pages/ai-page', '/products/my-draft', '/pages/my-page']) {
        expect((await live(path, extra)).statusCode).toBe(404);
      }
    }
  });

  it('keeps nothing of a suggestion in the page cache: the same page asked twice is the published one both times', async () => {
    const first = (await live('/collections/all?lang=en')).body;
    const second = (await live('/collections/all?lang=en')).body;
    expect(first).toBe(second);
    expect(second).not.toContain(SUGGESTED);
  });
});
