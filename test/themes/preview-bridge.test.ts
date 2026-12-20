// UI-8, the server half (spec 11.4): the bridge that lets the merchant's page see into the frame
// is a file of the preview host only. A preview page loads it by a script tag with a src (the
// storefront's policy allows no inline script); a published store neither carries the tag nor
// serves the file, and a version that is not the token's gets nothing from the preview host.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedVersion, type SeededStore } from './db-seed.ts';
import { markedThemeFiles, previewHost, startHarness, storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;
let alpha: SeededStore & { versionId: string };
let draftId: string;
const FILE = 'arabfy-preview-bridge.js';

beforeAll(async () => {
  h = await startHarness();
  alpha = await h.seedLiveStore('alpha-shop');
  draftId = await seedVersion(h.td, alpha.id, { final: 'draft', files: await markedThemeFiles('draft') });
});
afterAll(async () => {
  await h.close();
});

const tokenOf = async (): Promise<string> => (await h.previews.create({ storeId: alpha.id, versionId: draftId })).token;

describe('the preview host', () => {
  it('serves the bridge as a script, told the platform origin and nobody else\'s', async () => {
    const host = previewHost(await tokenOf(), 'alpha-shop');
    const res = await h.get(host, `/assets/${draftId}/${FILE}`);
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-type'])).toContain('text/javascript');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body).toContain('var HOME = "http://arabfy.localhost');
    expect(res.body).toContain('"nobel:mark"');
    expect(res.body).not.toContain('__NOBEL_');
  });

  it('puts one script tag with a src in the page, and no inline script', async () => {
    const host = previewHost(await tokenOf(), 'alpha-shop');
    const page = (await h.get(host, '/')).body;
    expect(page).toContain(`<script src="/assets/${draftId}/${FILE}"></script>`);
    const inline = [...page.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gu)];
    expect(inline).toEqual([]);
  });

  it('answers the bridge of a version that is not the token\'s with 404', async () => {
    const host = previewHost(await tokenOf(), 'alpha-shop');
    expect((await h.get(host, `/assets/${alpha.versionId}/${FILE}`)).statusCode).toBe(404);
  });
});

describe('a published store', () => {
  it('has no bridge tag in its pages and answers the bridge\'s name with 404', async () => {
    const page = await h.get(storeHost('alpha-shop'), '/');
    expect(page.statusCode).toBe(200);
    expect(page.body).not.toContain(FILE);
    expect((await h.get(storeHost('alpha-shop'), `/assets/${alpha.versionId}/${FILE}`)).statusCode).toBe(404);
    expect((await h.get(storeHost('alpha-shop'), `/assets/${draftId}/${FILE}`)).statusCode).toBe(404);
  });
});
