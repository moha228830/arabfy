// R7-5: the page that refuses a checkout from a preview address (EDT-10) is a page of the preview like any other
// (EDT-11): it carries the engine's preview bar, in the page's language and direction, over a body of its own styling
// that no theme can change. A script that asks for JSON gets the code and no page.
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let shop: Shop;
let previewHost: string;
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

beforeAll(async () => {
  kit = await startPages({ previewBar: true });
  shop = await kit.shop();
  previewHost = `0123456789abcdef0123--${shop.subdomain}.stores.localhost`;
});
afterAll(async () => {
  await kit.close();
});

const refuse = (payload: string, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> =>
  kit.app.inject({ method: 'POST', url: '/checkout', headers: { host: previewHost, ...FORM, ...headers }, payload });

describe('the refusal of a checkout from a preview', () => {
  it.each([['ar', 'rtl', 'شريط المعاينة'], ['en', 'ltr', 'Preview bar']] as const)('carries the preview bar for the store, in %s', async (lang, dir, label) => {
    const reply = await refuse(`lang=${lang}`);
    expect(reply.statusCode).toBe(403);
    expect(reply.body).toMatch(/<body[^>]*><arabfy-preview-bar /u);
    expect(reply.body).toContain(`aria-label="${label}"`);
    expect(reply.body).toContain(`dir="${dir}"`);
    expect(reply.body).toContain(`/panel/#/stores/${shop.storeId}/customize?confirm=publish`);
    expect(reply.body).toContain('<style>');
    expect(reply.headers['content-security-policy']).toContain("style-src 'self' 'unsafe-inline'");
  });

  it('gives a script the code and no page, so no bar', async () => {
    const reply = await refuse('', { accept: 'application/json' });
    expect(reply.statusCode).toBe(403);
    expect(JSON.parse(reply.body)).toMatchObject({ code: 'checkout.preview_only' });
    expect(reply.body).not.toContain('arabfy-preview-bar');
  });

  it('is still the notice, without a bar, for a store the program does not know', async () => {
    const reply = await kit.app.inject({ method: 'POST', url: '/checkout', headers: { host: 'ffffffffffffffffffff--nosuchstore.stores.localhost', ...FORM }, payload: 'lang=en' });
    expect(reply.statusCode).toBe(403);
    expect(reply.body).toContain('This is a preview');
    expect(reply.body).not.toContain('arabfy-preview-bar');
  });
});
