// Audit 19: the addresses the page's links and menus carry from nobel (`/terms`, `/privacy`, `/refund`,
// `/guide`, `/support`, `/pricing`) must not answer 404. The policies moved for good to the platform's own pages
// (`/legal/<kind>`); the three pages Arabfy has not made yet send the visitor home, for now (a temporary move,
// so a browser does not remember it when the page exists).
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
  for (const [from, to] of [['/terms', '/legal/terms'], ['/privacy', '/legal/privacy'], ['/refund', '/legal/terms']] as const) {
    it(`${from} moves for good to ${to}`, async () => {
      const reply = await get(from);
      expect(reply.statusCode).toBe(301);
      expect(reply.headers['location']).toBe(to);
    });
  }
});

describe('the pages Arabfy has not made', () => {
  for (const from of ['/guide', '/support', '/pricing']) {
    it(`${from} goes home, temporarily`, async () => {
      const reply = await get(from);
      expect(reply.statusCode).toBe(302);
      expect(reply.headers['location']).toBe('/');
    });
  }
});
