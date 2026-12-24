// The media host (spec 4.2, 17): uploaded files, on media.<stores domain>, with
// no cookies, immutable caching, nosniff and a sandbox policy. Anything that is
// not exactly `/<store>/<object>.<ext>` of a file that is there is a plain 404,
// and no other host is touched.
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as f from './images.ts';
import { createMediaHttp, type MediaHttp } from './http-kit.ts';

let h: MediaHttp;
let storeId: string;
let token: string;
let pngPath: string;
const PNG = f.png(120, 80);
const VIEW = z.object({ id: z.string(), url: z.string(), sha256: z.string() });
/** What the upload kept: the picture as the encoder wrote it, not as it was sent. */
let STORED: Uint8Array;

beforeAll(async () => {
  h = await createMediaHttp();
  ({ storeId, token } = await h.member('served'));
  const reply = await h.call('POST', `/v1/stores/${storeId}/media`, {
    token,
    body: PNG,
    headers: { 'content-type': 'application/octet-stream', 'x-filename': 'a.png' },
  });
  const view = VIEW.parse(reply.json());
  pngPath = new URL(view.url).pathname;
  STORED = (await h.rig.blobs.get(`${storeId}/${view.sha256}`)) ?? new Uint8Array();
});
afterAll(async () => {
  await h.close();
});

const MEDIA = 'media.stores.test';

const check = async (path: string): Promise<void> => {
  const reply = await h.host(MEDIA, path);
  expect(reply.status, path).toBe(404);
  expect(reply.headers['cache-control']).toBe('no-store');
  expect(reply.headers['x-content-type-options']).toBe('nosniff');
  expect(String(reply.headers['content-security-policy'])).toContain('sandbox');
  expect(reply.headers['set-cookie']).toBeUndefined();
  expect(reply.body.toString()).not.toContain('<');
};

describe('serving a file', () => {
  it('sends the bytes with the type from the file, kept for good, never sniffed, in a sandbox, with no cookie', async () => {
    const reply = await h.host(MEDIA, pngPath);
    expect(reply.status).toBe(200);
    expect(Array.from(reply.body)).toEqual(Array.from(STORED));
    expect(reply.headers['content-type']).toBe('image/png');
    expect(reply.headers['content-length']).toBe(String(STORED.byteLength));
    expect(reply.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(reply.headers['x-content-type-options']).toBe('nosniff');
    expect(String(reply.headers['content-security-policy'])).toMatch(/(^|;\s*)sandbox(\s*;|$)/u);
    expect(String(reply.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(reply.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(reply.headers['access-control-allow-origin']).toBe('*');
    expect(reply.headers['set-cookie']).toBeUndefined();
    expect(reply.headers['etag']).toMatch(/^"[0-9a-f]{64}"$/u);
  });

  it('does not answer a cookie with a cookie, and does not echo what the request carried', async () => {
    const reply = await h.host(MEDIA, pngPath, { headers: { cookie: '__Host-session=secret', authorization: 'Bearer secret' } });
    expect(reply.status).toBe(200);
    expect(reply.headers['set-cookie']).toBeUndefined();
    expect(JSON.stringify(reply.headers)).not.toContain('secret');
    expect(reply.headers['vary']).toBeUndefined();
  });

  it('answers 304 to a matching If-None-Match and a HEAD without a body', async () => {
    const first = await h.host(MEDIA, pngPath);
    const etag = String(first.headers['etag']);
    const cached = await h.host(MEDIA, pngPath, { headers: { 'if-none-match': etag } });
    expect(cached.status).toBe(304);
    expect(cached.body.byteLength).toBe(0);
    expect((await h.host(MEDIA, pngPath, { headers: { 'if-none-match': '"other"' } })).status).toBe(200);
    const head = await h.host(MEDIA, pngPath, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.body.byteLength).toBe(0);
    expect(head.headers['content-length']).toBe(String(STORED.byteLength));
  });

  it('sends the picture itself for a size it already fits (a copy is never larger; resize.test.ts has the copies)', async () => {
    const reply = await h.host(MEDIA, `${pngPath}?width=300&height=200`);
    expect(reply.status).toBe(200);
    expect(Array.from(reply.body)).toEqual(Array.from(STORED));
  });

  it('serves a font as a font, and the host name in any case or with a port', async () => {
    const reply = await h.call('POST', `/v1/stores/${storeId}/media`, { token, body: f.woff2(), headers: { 'content-type': 'application/octet-stream', 'x-filename': 'f.woff2' } });
    const path = new URL(VIEW.parse(reply.json()).url).pathname;
    expect((await h.host('MEDIA.Stores.Test:8443', path)).headers['content-type']).toBe('font/woff2');
  });
});

describe('what is not there', () => {

  it('is a plain 404 for ids that are not files, in every shape', async () => {
    const [, store, file] = pngPath.split('/');
    const id = String(file).split('.')[0] ?? '';
    for (const path of [
      '/',
      '/favicon.ico',
      `/${store ?? ''}`,
      `/${store ?? ''}/`,
      `/${store ?? ''}/${id}`,
      `/${store ?? ''}/${id}.jpg`,
      `/${store ?? ''}/${id}.svg`,
      `/${store ?? ''}/${id}.png/extra`,
      `/${store ?? ''}/${id}.png/..`,
      `/..%2F${store ?? ''}/${id}.png`,
      `/${store ?? ''}/%2e%2e/${id}.png`,
      `/${store?.toUpperCase() ?? ''}/${id}.png`,
      `/00000000-0000-4000-8000-000000000000/${id}.png`,
      `/${store ?? ''}/00000000-0000-4000-8000-000000000000.png`,
      '/etc/passwd',
      '/..%2F..%2Fetc%2Fpasswd',
      `/${store ?? ''}/${id}.png%00.jpg`,
      `//${store ?? ''}/${id}.png`,
    ]) {
      await check(path);
    }
  });

  it('is a 404 for a path that wanders, sent as it is over a socket (an inject call tidies the path first)', async () => {
    const [, store, file] = pngPath.split('/');
    await h.stores.listen({ port: 0, host: '127.0.0.1' });
    const address = h.stores.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const raw = (path: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path, headers: { host: MEDIA } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end();
      });
    expect(await raw(`/${store ?? ''}/${file ?? ''}`)).toBe(200);
    for (const path of [`/${store ?? ''}/../${store ?? ''}/${file ?? ''}`, `/${store ?? ''}/./${file ?? ''}`, `//${store ?? ''}/${file ?? ''}`, `/${store ?? ''}/${file ?? ''}/`, `/${store ?? ''}/${file ?? ''}%00`]) {
      expect(await raw(path), path).toBe(404);
    }
  });


  it('is a 404 for a file of another store, whichever store id is in the address', async () => {
    const other = await h.member('served-other');
    const [, , file] = pngPath.split('/');
    await check(`/${other.storeId}/${file ?? ''}`);
  });

  it('is a 404 after the file is deleted', async () => {
    const mine = await h.member('served-gone');
    const made = await h.call('POST', `/v1/stores/${mine.storeId}/media`, { token: mine.token, body: f.png(9, 9), headers: { 'content-type': 'application/octet-stream', 'x-filename': 'g.png' } });
    const view = VIEW.parse(made.json());
    expect((await h.host(MEDIA, new URL(view.url).pathname)).status).toBe(200);
    await h.call('DELETE', `/v1/stores/${mine.storeId}/media/${view.id}`, { token: mine.token });
    await check(new URL(view.url).pathname);
  });
});

describe('the host and the method', () => {
  it('takes GET and HEAD only', async () => {
    for (const method of ['POST', 'PUT', 'DELETE'] as const) {
      const reply = await h.host(MEDIA, pngPath, { method });
      expect(reply.status, method).toBe(405);
      expect(reply.headers['allow']).toBe('GET, HEAD');
    }
  });

  it('leaves every other host to the stores server', async () => {
    for (const host of ['shop.stores.test', 'arabfy.test', 'checkout.stores.test', 'media.other.test', 'x.media.stores.test', 'stores.test', '']) {
      const reply = await h.host(host, pngPath);
      expect(reply.body.toString(), host).toBe('page');
    }
    expect((await h.host('shop.stores.test', pngPath, { method: 'POST' })).body.toString()).toBe('page-405');
  });

  it('answers 503 and keeps the words to itself when the files cannot be read', async () => {
    let failing = false;
    const broken = await createMediaHttp({
      blobs: (inner) => ({ ...inner, stream: (key) => (failing ? Promise.reject(new Error('EIO /secret/path')) : inner.stream(key)) }),
    });
    try {
      const mine = await broken.member('served-broken');
      const made = await broken.call('POST', `/v1/stores/${mine.storeId}/media`, { token: mine.token, body: f.png(7, 7), headers: { 'content-type': 'application/octet-stream', 'x-filename': 'b.png' } });
      const path = new URL(VIEW.parse(made.json()).url).pathname;
      failing = true;
      const reply = await broken.host(MEDIA, path);
      expect(reply.status).toBe(503);
      expect(reply.headers['cache-control']).toBe('no-store');
      expect(reply.body.toString()).not.toContain('secret');
    } finally {
      await broken.close();
    }
  });
});
