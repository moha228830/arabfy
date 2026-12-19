// THM-23 (spec 4.2): a preview address with a good token resolves to its store
// and renders the version the token points at; an address with more than one
// `--`, or a token of the wrong length, is a 404 that never touches a theme.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedVersion, type SeededStore } from './db-seed.ts';
import { markedThemeFiles, previewHost, startHarness, storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;
let alpha: SeededStore & { versionId: string };
let beta: SeededStore & { versionId: string };
let draftId: string;
let token: string;
const tokenStart = (n: number): string => token.slice(0, n);

beforeAll(async () => {
  h = await startHarness();
  alpha = await h.seedLiveStore('alpha-shop', { files: await markedThemeFiles('published') });
  beta = await h.seedLiveStore('beta-shop');
  draftId = await seedVersion(h.td, alpha.id, { final: 'draft', files: await markedThemeFiles('draft') });
  token = (await h.previews.create({ storeId: alpha.id, versionId: draftId })).token;
});

afterAll(async () => {
  await h.close();
});

describe('a correct preview address', () => {
  it('resolves to its store and renders the version of the token, not the published one', async () => {
    const preview = await h.get(previewHost(token, 'alpha-shop'), '/');
    expect(preview.statusCode).toBe(200);
    expect(preview.body).toContain('data-version="draft"');
    expect(h.calls.renderRequests.at(-1)).toMatchObject({ themeVersionId: draftId, data: { kind: 'store', storeId: alpha.id } });

    const live = await h.get(storeHost('alpha-shop'), '/');
    expect(live.body).toContain('data-version="published"');
    expect(h.calls.renderRequests.at(-1)?.themeVersionId).toBe(alpha.versionId);
  });

  it('reads the store name from the host, in any letter case', async () => {
    const res = await h.get(previewHost(token, 'alpha-shop').toUpperCase(), '/');
    expect(res.statusCode).toBe(200);
  });

  it('accepts a port on the host header', async () => {
    const res = await h.get(`${previewHost(token, 'alpha-shop')}:8443`, '/');
    expect(res.statusCode).toBe(200);
  });

  it("is the store's address in the head, not the preview's", async () => {
    const res = await h.get(previewHost(token, 'alpha-shop'), '/');
    expect(res.body).toContain('<link rel="canonical" href="http://alpha-shop.stores.localhost/">');
    expect(res.body).not.toContain(token);
  });
});

describe('an address that is not a preview address', () => {
  const cases: readonly (readonly [string, () => string])[] = [
    ['two `--` separators', () => `${token}--alpha--shop.stores.localhost`],
    ['two `--` after the store name', () => `${token}--alpha-shop--.stores.localhost`],
    ['`--` first, then a token', () => `--${token}--alpha-shop.stores.localhost`],
    ['a token one character short', () => `${tokenStart(19)}--alpha-shop.stores.localhost`],
    ['a token one character long', () => `${token}a--alpha-shop.stores.localhost`],
    ['a token of ten characters', () => `${tokenStart(10)}--alpha-shop.stores.localhost`],
    ['no token', () => '--alpha-shop.stores.localhost'],
    ['a token with a character outside a to f', () => `${tokenStart(19)}g--alpha-shop.stores.localhost`],
    ['no store name', () => `${token}--.stores.localhost`],
    ['a store name too short', () => `${token}--ab.stores.localhost`],
    ['a reserved store name', () => `${token}--admin.stores.localhost`],
    ['another label in front', () => `x.${token}--alpha-shop.stores.localhost`],
    ['the platform domain', () => `${token}--alpha-shop.arabfy.localhost`],
  ];

  it.each(cases)('%s is a 404 from the engine, with no theme read and nothing stored', async (_name, host) => {
    const renders = h.calls.renders;
    const res = await h.get(host(), '/');
    expect(res.statusCode).toBe(404);
    expect(res.body).toContain('data-engine-page=');
    expect(res.body).not.toContain('<main id="main"');
    expect(res.headers['cache-control']).toMatch(/no-store/u);
    expect(h.calls.renders).toBe(renders);
  });
});

describe('a well-formed address that points nowhere', () => {
  it('a token that was never issued is a 404', async () => {
    const res = await h.get(previewHost('0123456789abcdef0123', 'alpha-shop'), '/');
    expect(res.statusCode).toBe(404);
  });

  it("a token used on another store's host is a 404", async () => {
    const renders = h.calls.renders;
    const res = await h.get(previewHost(token, 'beta-shop'), '/');
    expect(res.statusCode).toBe(404);
    expect(h.calls.renders).toBe(renders);
    expect(beta.versionId).not.toBe(draftId);
  });

  it('a token for a store that does not exist is a 404', async () => {
    expect((await h.get(previewHost(token, 'nobody-here'), '/')).statusCode).toBe(404);
  });
});
