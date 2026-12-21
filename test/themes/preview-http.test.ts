// THM-17, the HTTP half (spec 4.2, 11.4): a preview token that expired, or that
// belongs to another store, is a 404 and the answer is never stored; every
// preview response says so. (The data half is test/themes/preview.test.ts.)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import { seedVersion, type SeededStore } from './db-seed.ts';
import { markedThemeFiles, previewHost, startHarness, storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;
let alpha: SeededStore & { versionId: string };
let beta: SeededStore & { versionId: string };
let draftId: string;
let betaDraftId: string;

beforeAll(async () => {
  h = await startHarness();
  alpha = await h.seedLiveStore('alpha-shop');
  beta = await h.seedLiveStore('beta-shop');
  draftId = await seedVersion(h.td, alpha.id, { final: 'draft', files: await markedThemeFiles('draft') });
  betaDraftId = await seedVersion(h.td, beta.id, { final: 'draft', files: await markedThemeFiles('beta-draft') });
});

afterAll(async () => {
  await h.close();
});

async function freshToken(storeId = alpha.id, versionId = draftId): Promise<string> {
  return (await h.previews.create({ storeId, versionId })).token;
}

function expectNeverStored(res: { headers: Record<string, unknown> }): void {
  expect(res.headers['cache-control']).toBe('private, no-store');
  expect(res.headers['referrer-policy']).toBe('no-referrer');
  expect(res.headers['etag']).toBeUndefined();
  expect(res.headers['set-cookie']).toBeUndefined();
}

describe('a live token', () => {
  it('shows the draft, and says it must not be kept or passed on', async () => {
    const token = await freshToken();
    const res = await h.get(previewHost(token, 'alpha-shop'), '/');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('data-version="draft"');
    expectNeverStored(res);
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.body).toContain('<meta name="robots" content="noindex">');
    expect(res.headers['content-security-policy']).toContain('frame-ancestors http://arabfy.localhost');
  });

  it('keeps its 404 pages out of the cache too', async () => {
    const token = await freshToken();
    const res = await h.get(previewHost(token, 'alpha-shop'), '/products/none');
    expect(res.statusCode).toBe(404);
    expectNeverStored(res);
  });

  it('serves the assets of its own version only, and not for keeps', async () => {
    const token = await freshToken();
    const host = previewHost(token, 'alpha-shop');
    const own = await h.get(host, `/assets/${draftId}/theme.css`);
    expect(own.statusCode).toBe(200);
    expectNeverStored(own);
    expect((await h.get(host, `/assets/${alpha.versionId}/theme.css`)).statusCode).toBe(404);
  });

  it('lives up to the last millisecond of its two hours, and no longer', async () => {
    const token = await freshToken();
    h.clock.advance(LIMITS.previewTokenTtlMs - 1);
    expect((await h.get(previewHost(token, 'alpha-shop'), '/')).statusCode).toBe(200);
    h.clock.advance(1);
    expect((await h.get(previewHost(token, 'alpha-shop'), '/')).statusCode).toBe(404);
  });
});

describe('a token that expired', () => {
  it('is a 404 that is never stored, and no theme is read for it', async () => {
    const token = await freshToken();
    h.clock.advance(LIMITS.previewTokenTtlMs + 1);
    const renders = h.calls.renders;
    const res = await h.get(previewHost(token, 'alpha-shop'), '/');
    expect(res.statusCode).toBe(404);
    expect(res.body).toContain('data-engine-page=');
    expect(res.body).not.toContain('data-version="draft"');
    expectNeverStored(res);
    expect(h.calls.renders).toBe(renders);
  });

  it('takes its assets away with it', async () => {
    const token = await freshToken();
    h.clock.advance(LIMITS.previewTokenTtlMs + 1);
    const res = await h.get(previewHost(token, 'alpha-shop'), `/assets/${draftId}/theme.css`);
    expect(res.statusCode).toBe(404);
    expectNeverStored(res);
  });
});

describe("another store's token", () => {
  it('is a 404 that is never stored, and shows nothing of either store', async () => {
    const betaToken = await freshToken(beta.id, betaDraftId);
    const renders = h.calls.renders;
    const res = await h.get(previewHost(betaToken, 'alpha-shop'), '/');
    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('data-version=');
    expectNeverStored(res);
    expect(h.calls.renders).toBe(renders);
    // and it still works where it belongs
    expect((await h.get(previewHost(betaToken, 'beta-shop'), '/')).body).toContain('data-version="beta-draft"');
  });

  it('is a 404 for its assets as well', async () => {
    const betaToken = await freshToken(beta.id, betaDraftId);
    const res = await h.get(previewHost(betaToken, 'alpha-shop'), `/assets/${betaDraftId}/theme.css`);
    expect(res.statusCode).toBe(404);
    expectNeverStored(res);
  });
});

describe('a token that never existed', () => {
  it('is a 404 that is never stored', async () => {
    const res = await h.get(previewHost('deadbeefdeadbeefdead', 'alpha-shop'), '/');
    expect(res.statusCode).toBe(404);
    expectNeverStored(res);
  });
});

describe('a store that is not open', () => {
  it('shows no preview, whatever the token', async () => {
    const token = await freshToken();
    await h.td.admin.query("UPDATE stores SET status = 'suspended', suspended_at = now() WHERE id = $1", [alpha.id]);
    try {
      const res = await h.get(previewHost(token, 'alpha-shop'), '/');
      expect(res.statusCode).toBe(503);
      expect(res.body).toContain('هذا المتجر غير متاح حاليًا');
      expect(res.body).not.toContain('data-version="draft"');
      expectNeverStored(res);
    } finally {
      await h.td.admin.query("UPDATE stores SET status = 'active', suspended_at = NULL WHERE id = $1", [alpha.id]);
    }
    expect((await h.get(previewHost(token, 'alpha-shop'), '/')).statusCode).toBe(200);
    expect((await h.get(storeHost('alpha-shop'), '/')).statusCode).toBe(200);
  });
});
