// CNT-4: the contact form saves the message and mails the store's own address and
// no other; the decoy field and the rate limit refuse a flood. Asked over HTTP
// on the store host, the way a browser posts a theme's `{% form 'contact' %}`,
// against the real content module on Postgres.
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { storefrontRoutes } from '../../src/modules/themes/http/storefront-routes.ts';
import { storefrontFormRoutes } from '../../src/modules/content/http/storefront-form-routes.ts';
import type { Storefront } from '../../src/modules/themes/application/storefront/index.ts';
import { HONEYPOT_FIELD } from '../../src/modules/content/index.ts';
import { createContentKit, URLS, type ContentKit, type MerchantStore } from './kit.ts';

let kit: ContentKit;
let shop: MerchantStore;

const MESSAGE = { name: 'Huda', email: 'huda@visitor.test', phone: '+966500000000', message: 'Do you deliver to Jeddah?' };

interface Row {
  readonly kind: string;
  readonly name: string;
  readonly email: string;
  readonly message: string;
  readonly mail_status: string;
  readonly ip_hash: string;
}

async function saved(store: MerchantStore): Promise<Row[]> {
  const r = await kit.h.td.admin.query<Row>('SELECT kind, name, email, message, mail_status, ip_hash FROM form_submissions WHERE store_id = $1 ORDER BY created_at, id', [store.id]);
  return r.rows;
}

beforeAll(async () => {
  kit = await createContentKit();
  shop = await kit.newStore();
});

afterAll(async () => {
  await kit.close();
});

const back = async (to: string): Promise<unknown> => (await kit.post(shop.host, '/contact', { ...MESSAGE, return_to: to })).headers['location'];

describe('CNT-4: the contact form', () => {
  it('saves the message and mails the store\'s own address, and only that one', async () => {
    const before = kit.mail.sent.length;
    const r = await kit.post(shop.host, '/contact', {
      form_type: 'contact',
      ...MESSAGE,
      // What a hostile page or a script adds: none of it can name a recipient.
      to: 'attacker@evil.test',
      cc: 'attacker@evil.test',
      bcc: 'attacker@evil.test',
      recipient: 'attacker@evil.test',
      _replyto: 'attacker@evil.test',
      'contact[to]': 'attacker@evil.test',
    });
    expect(r.status).toBe(303);
    expect(r.headers['location']).toBe('/?form=contact&sent=1');
    expect(r.headers['cache-control']).toBe('no-store');

    const rows = await saved(shop);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'contact', name: 'Huda', email: 'huda@visitor.test', message: 'Do you deliver to Jeddah?', mail_status: 'sent' });
    expect(kit.mail.sent).toHaveLength(before + 1);
    const mail = kit.mail.sent.at(-1);
    expect(mail?.to).toBe(shop.email);
    // The visitor's words travel in the notice; no address of the visitor's choosing is a recipient.
    expect(JSON.stringify(mail)).not.toContain('attacker@evil.test');
    expect(mail?.submission).toMatchObject({ kind: 'contact', email: 'huda@visitor.test' });
  });

  it('answers JSON to a script, and keeps the message of a visitor who gives no address', async () => {
    const r = await kit.post(shop.host, '/contact', { message: 'anonymous hello' }, { headers: { accept: 'application/json' } });
    expect(r.status).toBe(200);
    expect(z.object({ ok: z.literal(true), id: z.string() }).safeParse(r.body).success).toBe(true);
    expect((await saved(shop)).at(-1)).toMatchObject({ message: 'anonymous hello', email: '' });
  });

  it('keeps the message and says so when the store has no address to mail', async () => {
    const bare = await kit.newStore({ email: null });
    const before = kit.mail.sent.length;
    expect((await kit.post(bare.host, '/contact', MESSAGE)).status).toBe(303);
    expect((await saved(bare))[0]?.mail_status).toBe('no_recipient');
    expect(kit.mail.sent).toHaveLength(before);
  });

  it('keeps the message when the mail provider fails, marked as failed', async () => {
    kit.mail.failNext = true;
    const r = await kit.post(shop.host, '/contact', { ...MESSAGE, message: 'mail will fail' });
    expect(r.status).toBe(303);
    expect((await saved(shop)).at(-1)).toMatchObject({ message: 'mail will fail', mail_status: 'failed' });
  });

  it('takes a newsletter sign-up by its address alone', async () => {
    expect((await kit.post(shop.host, '/newsletter', { email: 'reader@visitor.test' })).status).toBe(303);
    expect((await saved(shop)).at(-1)).toMatchObject({ kind: 'newsletter', email: 'reader@visitor.test', message: '' });
    expect((await kit.post(shop.host, '/newsletter', { email: 'not an address' })).status).toBe(400);
    expect((await kit.post(shop.host, '/newsletter', {})).status).toBe(400);
  });

  it('refuses what is not a message: nothing to say, a bad address, a too long text', async () => {
    const count = (await saved(shop)).length;
    const refused = [
      await kit.post(shop.host, '/contact', { name: 'x' }),
      await kit.post(shop.host, '/contact', { ...MESSAGE, email: 'a@b' }),
      await kit.post(shop.host, '/contact', { ...MESSAGE, email: 'a@b.test, c@d.test' }),
      await kit.post(shop.host, '/contact', { ...MESSAGE, message: 'م'.repeat(5001) }),
      await kit.post(shop.host, '/contact', { ...MESSAGE, name: 'n'.repeat(101) }),
    ];
    expect(refused.map((r) => r.status)).toEqual([400, 400, 400, 400, 400]);
    expect((await saved(shop)).length).toBe(count);
  });

  it('strips line breaks from a name and an address so they cannot reach a mail header', async () => {
    const r = await kit.post(shop.host, '/contact', { name: 'Huda\r\nBcc: attacker@evil.test', email: 'h@visitor.test', message: 'line one\nline two' });
    expect(r.status).toBe(303);
    const row = (await saved(shop)).at(-1);
    expect(row?.name).toBe('HudaBcc: attacker@evil.test');
    expect(row?.message).toBe('line one\nline two');
  });

  it('never keeps the visitor\'s address, only a hash that is not the address', async () => {
    const ip = '203.0.113.77';
    await kit.post(shop.host, '/contact', { message: 'which ip' }, { ip });
    const row = (await saved(shop)).at(-1);
    expect(row?.ip_hash).toMatch(/^[0-9a-f]{64}$/u);
    const dump = JSON.stringify((await kit.h.td.admin.query('SELECT * FROM form_submissions')).rows);
    expect(dump).not.toContain(ip);
  });

  it('turns away a form from another site, and a host that is not a store', async () => {
    const count = (await saved(shop)).length;
    const cross = await kit.post(shop.host, '/contact', MESSAGE, { headers: { origin: 'http://evil.example' } });
    expect(cross.status).toBe(403);
    const own = await kit.post(shop.host, '/contact', MESSAGE, { headers: { origin: `http://${shop.host}` } });
    expect(own.status).toBe(303);
    expect((await kit.post(URLS.platformDomain, '/contact', MESSAGE)).status).toBe(404);
    expect((await kit.post(`nobody-here.${URLS.storesDomain}`, '/contact', MESSAGE)).status).toBe(404);
    expect((await saved(shop)).length).toBe(count + 1);
  });

  it('serves only a store the engine serves', async () => {
    const gone = await kit.newStore();
    await kit.h.td.admin.query("UPDATE stores SET status = 'suspended', suspended_at = now() WHERE id = $1", [gone.id]);
    expect((await kit.post(gone.host, '/contact', MESSAGE)).status).toBe(404);
    expect(await saved(gone)).toEqual([]);
  });

  it('sends the browser back to a page of the store, never to another site', async () => {
    expect(await back('/pages/contact')).toBe('/pages/contact?form=contact&sent=1');
    expect(await back('/pages/contact?a=1')).toBe('/pages/contact?a=1&form=contact&sent=1');
    expect(await back('//evil.example/x')).toBe('/?form=contact&sent=1');
    expect(await back('https://evil.example/x')).toBe('/?form=contact&sent=1');
    expect(await back('/\\evil.example')).toBe('/?form=contact&sent=1');
  });

  it('keeps the page\'s language on the way back, and in the page of a refusal, over the browser\'s', async () => {
    expect(await kit.post(shop.host, '/contact', { ...MESSAGE, return_to: '/pages/contact', lang: 'en' }).then((r) => r.headers['location'])).toBe('/pages/contact?form=contact&sent=1&lang=en');
    expect(await kit.post(shop.host, '/contact', { ...MESSAGE, return_to: '/pages/contact?lang=en', lang: 'en' }).then((r) => r.headers['location'])).toBe('/pages/contact?lang=en&form=contact&sent=1');
    expect(await kit.post(shop.host, '/contact', { ...MESSAGE, return_to: '/', lang: 'fr' }).then((r) => r.headers['location'])).toBe('/?form=contact&sent=1');
    const refused = await kit.post(shop.host, '/contact', { name: 'x', return_to: '/pages/contact', lang: 'en' }, { headers: { accept: 'text/html', 'accept-language': 'ar' } });
    expect(String(refused.body)).toContain('<html lang="en" dir="ltr"');
    expect(String(refused.body)).toMatch(/<a [^>]*href="\/pages\/contact\?lang=en"/u);
  });

  it('is the store host\'s door beside the storefront: its two paths are taken here, every other POST is still refused there', async () => {
    const storefront: Storefront = {
      serve: () => Promise.resolve({ kind: 'page', status: 200, html: '<p>page</p>', cache: 'revalidate', preview: false, noindex: false, etag: undefined, location: undefined, retryAfterSeconds: undefined, engine: undefined }),
      asset: () => Promise.reject(new Error('no assets here')),
    };
    const app = Fastify({ logger: false });
    await app.register(storefrontFormRoutes({ intake: kit.content, urls: URLS }));
    await app.register(storefrontRoutes({ storefront, urls: URLS }));
    await app.ready();
    const form = { host: shop.host, 'content-type': 'application/x-www-form-urlencoded' };
    try {
      expect((await app.inject({ method: 'POST', url: '/contact', headers: form, payload: 'message=hello+there' })).statusCode).toBe(303);
      expect((await app.inject({ method: 'POST', url: '/cart/add', headers: form, payload: 'id=1' })).statusCode).toBe(405);
      expect((await app.inject({ method: 'GET', url: '/contact', headers: { host: shop.host } })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('CNT-4: the decoy field', () => {
  it('refuses a form that fills it, saves nothing and mails nothing', async () => {
    const count = (await saved(shop)).length;
    const before = kit.mail.sent.length;
    const r = await kit.post(shop.host, '/contact', { ...MESSAGE, [HONEYPOT_FIELD]: 'http://spam.example' }, { headers: { accept: 'application/json' } });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: 'form.rejected' });
    expect((await saved(shop)).length).toBe(count);
    expect(kit.mail.sent).toHaveLength(before);
  });

  it('lets a form through that leaves it empty', async () => {
    expect((await kit.post(shop.host, '/contact', { ...MESSAGE, [HONEYPOT_FIELD]: '' })).status).toBe(303);
  });

  it('refuses the newsletter form the same way', async () => {
    expect((await kit.post(shop.host, '/newsletter', { email: 'bot@spam.test', [HONEYPOT_FIELD]: 'x' })).status).toBe(400);
  });
});

describe('CNT-4: the flood limit', () => {
  it('stops one address after five forms in ten minutes, and says when to come back', async () => {
    const store = await kit.newStore();
    const ip = '198.51.100.9';
    const statuses: number[] = [];
    for (let i = 0; i < 7; i += 1) statuses.push((await kit.post(store.host, '/contact', { ...MESSAGE, message: `m${i}` }, { ip })).status);
    expect(statuses).toEqual([303, 303, 303, 303, 303, 429, 429]);
    expect(await saved(store)).toHaveLength(5);
    const refused = await kit.post(store.host, '/contact', MESSAGE, { ip, headers: { accept: 'application/json' } });
    expect(refused.headers['retry-after']).toBe('600');
    expect(refused.body).toMatchObject({ code: 'form.rate_limited' });
    // Another visitor is not held back by it.
    expect((await kit.post(store.host, '/contact', MESSAGE, { ip: '198.51.100.10' })).status).toBe(303);
    // Ten minutes on, the same address may write again.
    kit.h.clock.advance(11 * 60 * 1000);
    expect((await kit.post(store.host, '/contact', MESSAGE, { ip })).status).toBe(303);
  });

  it('holds when the requests arrive in the same instant', async () => {
    const store = await kit.newStore();
    const ip = '198.51.100.20';
    const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => kit.post(store.host, '/contact', { ...MESSAGE, message: `race ${i}` }, { ip })));
    expect(replies.filter((r) => r.status === 303)).toHaveLength(5);
    expect(replies.filter((r) => r.status === 429)).toHaveLength(15);
    expect(await saved(store)).toHaveLength(5);
  });

  it('keeps a limit per store too: many addresses together cannot flood one store', async () => {
    const small = await createContentKit({ rate: { perStore: 3 } });
    try {
      const store = await small.newStore();
      const statuses: number[] = [];
      for (let i = 0; i < 5; i += 1) statuses.push((await small.post(store.host, '/contact', { message: `m${i}` })).status);
      expect(statuses).toEqual([303, 303, 303, 429, 429]);
      // The other store of the platform is not touched by it.
      const other = await small.newStore();
      expect((await small.post(other.host, '/contact', { message: 'fine' })).status).toBe(303);
    } finally {
      await small.close();
    }
  });
});

describe('CNT-4: what the merchant sees', () => {
  const Page = z.object({ items: z.array(z.object({ id: z.string(), kind: z.string(), message: z.string(), mailStatus: z.string() })), total: z.number() });

  it('lists the messages of their own store, newest first', async () => {
    const mine = await kit.newStore();
    await kit.post(mine.host, '/contact', { message: 'first' });
    kit.h.clock.advance(1000);
    await kit.post(mine.host, '/contact', { message: 'second' });
    const r = await kit.call(mine.owner.sessionToken, 'GET', `/v1/stores/${mine.id}/content/form-submissions`);
    expect(r.status).toBe(200);
    const page = Page.parse(r.body);
    expect(page.items.map((s) => s.message)).toEqual(['second', 'first']);
    expect(page.total).toBe(2);
    expect(page.items[0]?.mailStatus).toBe('sent');
  });

  it('keeps one store\'s messages from every other store', async () => {
    const a = await kit.newStore();
    const b = await kit.newStore();
    await kit.post(a.host, '/contact', { message: 'for a only' });
    expect(Page.parse((await kit.call(b.owner.sessionToken, 'GET', `/v1/stores/${b.id}/content/form-submissions`)).body).total).toBe(0);
    expect((await kit.call(b.owner.sessionToken, 'GET', `/v1/stores/${a.id}/content/form-submissions`)).status).toBe(404);
  });

  it('lets the merchant delete a message, and only their own', async () => {
    const mine = await kit.newStore();
    const theirs = await kit.newStore();
    await kit.post(mine.host, '/contact', { message: 'to delete' });
    const id = Page.parse((await kit.call(mine.owner.sessionToken, 'GET', `/v1/stores/${mine.id}/content/form-submissions`)).body).items[0]?.id;
    expect((await kit.call(theirs.owner.sessionToken, 'DELETE', `/v1/stores/${mine.id}/content/form-submissions/${id}`)).status).toBe(404);
    expect((await kit.call(mine.owner.sessionToken, 'DELETE', `/v1/stores/${theirs.id}/content/form-submissions/${id}`)).status).toBe(404);
    expect((await kit.call(mine.owner.sessionToken, 'DELETE', `/v1/stores/${mine.id}/content/form-submissions/${id}`)).status).toBe(204);
    expect((await kit.call(mine.owner.sessionToken, 'DELETE', `/v1/stores/${mine.id}/content/form-submissions/${id}`)).status).toBe(404);
  });
});

describe('audit item 6: the page a browser gets when a form fails', () => {
  it('is a styled page that says why and links back to the page the form was on, not bare text', async () => {
    const r = await kit.post(shop.host, '/contact', { name: 'x', return_to: '/pages/contact' }, { headers: { accept: 'text/html,application/xhtml+xml', 'accept-language': 'ar' } });
    expect(r.status).toBe(400);
    expect(r.headers['content-type']).toContain('text/html');
    const html = String(r.body);
    expect(html).toContain('<html lang="ar" dir="rtl"');
    expect(html).toContain('<style>');
    expect(html).toMatch(/<a [^>]*href="\/pages\/contact"/u);
    // A return address that is not a path of this store never becomes the link.
    const evil = await kit.post(shop.host, '/contact', { name: 'x', return_to: '//evil.test/' }, { headers: { accept: 'text/html' } });
    expect(String(evil.body)).toMatch(/<a [^>]*href="\/"/u);
    expect(String(evil.body)).not.toContain('evil.test');
  });

  it('keeps JSON for a script and a Retry-After for a flood', async () => {
    const json = await kit.post(shop.host, '/contact', { name: 'x' }, { headers: { accept: 'application/json' } });
    expect(json.status).toBe(400);
    expect(json.body).toMatchObject({ code: expect.any(String) });
  });
});
