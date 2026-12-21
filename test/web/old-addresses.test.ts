// Audit 19: the addresses the page's links and menus carry from nobel (`/terms`, `/privacy`, `/refund`, `/guide`) must
// not answer 404, and the two nobel has no page for (`/support`, `/pricing`, which the page never links) answer a clean
// 404 in the page's own look rather than a redirect to the front door with no content. The policies moved for good to the
// platform's own pages (`/legal/<kind>`, refund included); the guide is a real page of Arabfy's own.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { merchantPage } from '../../src/modules/compat/http/routes.ts';
import { createFixture } from '../support/http-fixture.ts';

const WEB = fileURLToPath(new URL('../../apps/web/', import.meta.url));

async function get(url: string) {
  const fx = await createFixture({ bare: true, extra: [merchantPage({ webRoot: WEB })] });
  try {
    return await fx.server.app.inject({ method: 'GET', url });
  } finally {
    await fx.server.close();
  }
}

describe('the old policy addresses', () => {
  for (const kind of ['terms', 'privacy', 'refund']) {
    it(`/${kind} moves for good to /legal/${kind}, keeping the language asked for`, async () => {
      const reply = await get(`/${kind}`);
      expect(reply.statusCode).toBe(301);
      expect(reply.headers['location']).toBe(`/legal/${kind}`);
      const english = await get(`/${kind}?lang=en`);
      expect(english.statusCode).toBe(301);
      expect(english.headers['location']).toBe(`/legal/${kind}?lang=en`);
    });
  }
});

describe('the guide', () => {
  it('/guide is a real page in the language asked for, with the parts the page links to', async () => {
    const ar = await get('/guide');
    expect(ar.statusCode).toBe(200);
    expect(ar.headers['content-type']).toContain('text/html');
    expect(ar.body).toContain('<html lang="ar" dir="rtl">');
    for (const part of ['start', 'ai', 'templates', 'editor', 'publish', 'balance', 'services']) expect(ar.body, part).toContain(`id="ar-${part}"`);
    expect(ar.headers['content-security-policy']).toContain("default-src 'none'");
    const en = await get('/guide?lang=en');
    expect(en.body).toContain('<html lang="en" dir="ltr">');
    expect(en.body).toContain('id="ar-start"');
  });

  it('says nothing about hosting, code or top-ups, which Arabfy has none of', async () => {
    const body = (await get('/guide')).body;
    for (const word of ['استضافة', 'الوضع المتقدّم', 'شحن الرصيد']) expect(body, word).not.toContain(word);
  });
});

describe('the addresses nobel has no page for', () => {
  for (const from of ['/support', '/pricing']) {
    it(`${from} is a 404 page, not a move`, async () => {
      const reply = await get(from);
      expect(reply.statusCode).toBe(404);
      expect(reply.headers['content-type']).toContain('text/html');
      expect(reply.headers['location']).toBeUndefined();
      expect(reply.body).toContain('href="/"');
    });
  }
});
