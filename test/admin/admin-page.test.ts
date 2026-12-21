// The admin console's page, as the server sends it: only on the admin host, under a policy with no inline
// code, hashed assets kept for a year, the page itself revalidated, and a build that needs inline code refused.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { ADMIN_POLICY, adminPage } from '../../src/modules/admin/http/admin-page.ts';
import { createFixture } from '../support/http-fixture.ts';

const URLS: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };
const ADMIN = 'admin.arabfy.localhost';
const INDEX = '<!doctype html><html><head><script type="module" src="/admin/assets/index-a1.js"></script></head><body><div id="root"></div></body></html>';
const folders: string[] = [];

afterAll(async () => {
  await Promise.all(folders.map((f) => rm(f, { recursive: true, force: true })));
});

async function dist(index = INDEX): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'admin-dist-'));
  folders.push(root);
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'index.html'), index);
  await writeFile(join(root, 'assets/index-a1.js'), 'console.log(1)');
  await writeFile(join(root, 'notes.txt'), 'not served');
  return root;
}

async function serve(root: string) {
  const fx = await createFixture({ bare: true, extra: [adminPage({ distRoot: root, urls: URLS })] });
  return { fx, get: (url: string, host = ADMIN, headers: Record<string, string> = {}) => fx.server.app.inject({ method: 'GET', url, headers: { host, ...headers } }) };
}

describe('the admin page', () => {
  it('is served on the admin host with a strict policy, framing refused and revalidation asked', async () => {
    const { fx, get } = await serve(await dist());
    for (const url of ['/admin/', '/admin/index.html']) {
      const response = await get(url);
      expect(response.statusCode, url).toBe(200);
      expect(response.body).toBe(INDEX);
      expect(response.headers['content-security-policy']).toBe(ADMIN_POLICY);
      expect(response.headers['x-frame-options']).toBe('DENY');
      expect(response.headers['cache-control']).toBe('no-cache');
    }
    expect((await get('/admin')).statusCode).toBe(301);
    await fx.server.close();
  });

  it('keeps inline script, inline style and any outside origin out of the policy', () => {
    expect(ADMIN_POLICY).toContain("default-src 'none'");
    expect(ADMIN_POLICY).toContain("script-src 'self'");
    expect(ADMIN_POLICY).toContain("frame-ancestors 'none'");
    expect(ADMIN_POLICY).not.toMatch(/unsafe-inline|unsafe-eval|https?:/u);
  });

  it('answers the platform host, a store host and a made-up host with the same no-such-route', async () => {
    const { fx, get } = await serve(await dist());
    for (const host of ['arabfy.localhost', 'shop.stores.localhost', 'evil.example']) {
      expect((await get('/admin/', host)).statusCode, host).toBe(404);
      expect((await get('/admin/assets/index-a1.js', host)).statusCode, host).toBe(404);
    }
    await fx.server.close();
  });

  it('serves hashed assets for a year with a 304 on a matching tag, and nothing outside the closed list', async () => {
    const { fx, get } = await serve(await dist());
    const asset = await get('/admin/assets/index-a1.js');
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(asset.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect((await get('/admin/assets/index-a1.js', ADMIN, { 'if-none-match': String(asset.headers['etag']) })).statusCode).toBe(304);
    expect((await get('/admin/notes.txt')).statusCode).toBe(404);
    expect((await get('/admin/assets/../index.html')).statusCode).toBe(200);
    await fx.server.close();
  });

  it('refuses to start on a build that needs inline code, or on no build at all', async () => {
    for (const bad of ['<script>1</script>', '<style>a{}</style>', '<div style="x:y"></div>', '<a onclick="x()">']) {
      await expect(serve(await dist(`<!doctype html>${bad}`)), bad).rejects.toThrow(/inline|policy/u);
    }
    await expect(serve(join(tmpdir(), 'no-such-admin-dist'))).rejects.toThrow(/pnpm build:admin/u);
  });
});

describe('the admin files on the wire', () => {
  const BIG = 'export const row = { name: "item", price: 10 };\n'.repeat(4000);

  it('are packed with Brotli or gzip when the browser takes it, each with an etag of its own, on the admin host only', async () => {
    const root = await dist();
    await writeFile(join(root, 'assets/big-b2.js'), BIG);
    const { fx, get } = await serve(root);
    const url = '/admin/assets/big-b2.js';
    const plain = await get(url);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers['vary']).toBe('accept-encoding');
    expect(plain.rawPayload.length).toBe(Buffer.byteLength(BIG));
    const gz = await get(url, ADMIN, { 'accept-encoding': 'gzip' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.rawPayload).toString('utf8')).toBe(BIG);
    const br = await get(url, ADMIN, { 'accept-encoding': 'br, gzip' });
    expect(br.headers['content-encoding']).toBe('br');
    expect(brotliDecompressSync(br.rawPayload).toString('utf8')).toBe(BIG);
    expect(br.rawPayload.length).toBeLessThan(plain.rawPayload.length / 10);
    expect(new Set([plain.headers['etag'], gz.headers['etag'], br.headers['etag']]).size, 'three etags').toBe(3);
    expect((await get(url, ADMIN, { 'accept-encoding': 'br', 'if-none-match': String(br.headers['etag']) })).statusCode).toBe(304);
    // Packing does not open the file to another host.
    expect((await get(url, 'arabfy.localhost', { 'accept-encoding': 'br' })).statusCode).toBe(404);
    await fx.server.close();
  });
});
