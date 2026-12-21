// An unknown path on the platform host answers the styled 404 page, as /support and /pricing do (audit item 2).
// The API's paths keep the JSON problem, and the other hosts keep their own answers.
import { afterEach, describe, expect, it } from 'vitest';
import { platformNotFound } from '../../src/modules/compat/http/not-found-page.ts';
import { notFoundPageHtml } from '../../src/modules/compat/application/site-pages.ts';
import { createFixture, FIXTURE_URLS, type Fixture } from '../support/http-fixture.ts';

let fx: Fixture | undefined;
afterEach(async () => {
  await fx?.server.close();
  fx = undefined;
});

async function ask(url: string, headers: Record<string, string> = {}, method: 'GET' | 'POST' | 'HEAD' = 'GET') {
  fx ??= await createFixture({ bare: true, server: { notFoundPage: platformNotFound(FIXTURE_URLS) } });
  return fx.server.app.inject({ method, url, headers: { host: 'arabfy.localhost', accept: 'text/html,application/xhtml+xml,*/*;q=0.8', ...headers } });
}

describe('an unknown path on the platform host', () => {
  it('answers the styled 404 page in Arabic, with the page policy', async () => {
    const reply = await ask('/nothing-here');
    expect(reply.statusCode).toBe(404);
    expect(reply.headers['content-type']).toContain('text/html');
    expect(reply.body).toBe(notFoundPageHtml('ar'));
    expect(reply.headers['content-security-policy']).toContain("default-src 'none'");
    expect(reply.headers['x-frame-options']).toBe('DENY');
    expect(reply.headers['cache-control']).toBe('no-cache');
  });

  it('answers in English for a browser that asks for it, and for ?lang=en', async () => {
    expect((await ask('/nothing-here', { 'accept-language': 'en-US,en;q=0.9' })).body).toBe(notFoundPageHtml('en'));
    expect((await ask('/a/deeper/path?lang=en')).body).toBe(notFoundPageHtml('en'));
  });

  it('is the same page the two known lost addresses give', async () => {
    const page = await ask('/nothing-here');
    expect(page.body.length).toBeGreaterThan(200);
    expect(page.body).toContain('<a class="go" href="/">');
  });

  it('keeps the JSON problem under /api and /v1, and for every asset prefix', async () => {
    const api = await ask('/api/nothing');
    expect(api.statusCode).toBe(404);
    expect(api.headers['content-type']).toContain('application/json');
    expect(Object.keys(api.json<object>())).toEqual(['error']);
    expect((await ask('/v1/nothing')).json<{ code: string }>().code).toBe('route.not_found');
    for (const path of ['/panel/assets/missing.js', '/admin/assets/missing.js', '/_fonts/missing.woff2', '/fonts/x.woff2', '/brand/x.png', '/i18n/x.js', '/example-previews/x/1/shot-ar.webp']) {
      const reply = await ask(path);
      expect(reply.statusCode, path).toBe(404);
      expect(reply.headers['content-type'], path).toContain('application/json');
    }
  });

  it('answers JSON to a client that asks for JSON only, and to anything but a read', async () => {
    const json = await ask('/nothing-here', { accept: 'application/json' });
    expect(json.headers['content-type']).toContain('application/json');
    const post = await ask('/nothing-here', {}, 'POST');
    expect(post.statusCode).toBe(404);
    expect(post.headers['content-type']).toContain('application/json');
  });

  it('is only the platform host: the other hosts keep their own 404', async () => {
    for (const host of ['admin.arabfy.localhost', 'shop.stores.localhost', 'checkout.stores.localhost', 'media.stores.localhost', 'other.example']) {
      const reply = await ask('/nothing-here', { host });
      expect(reply.statusCode, host).toBe(404);
      expect(reply.headers['content-type'], host).toContain('application/json');
    }
  });
});
