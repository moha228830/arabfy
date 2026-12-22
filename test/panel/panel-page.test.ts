// The panel's page, as the server sends it (spec 4.2, 17): the built app from `apps/panel/dist` at
// /panel/ on the platform host, under a policy with no inline script, hashed assets kept for a year
// and the page itself always revalidated. Built here from a small folder of files, so the test does
// not depend on a build; the browser test then loads the real build under the same policy.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { panelPage } from '../../src/modules/compat/http/panel-page.ts';
import { createFixture } from '../support/http-fixture.ts';

const INDEX = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><link rel="stylesheet" href="/panel/assets/index-a1b2.css"><script type="module" src="/panel/assets/index-a1b2.js"></script></head><body><div id="root"></div></body></html>';

const folders: string[] = [];
afterAll(async () => {
  await Promise.all(folders.map((f) => rm(f, { recursive: true, force: true })));
});

async function dist(files: Readonly<Record<string, string>> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'panel-dist-'));
  folders.push(root);
  const all: Record<string, string> = { 'index.html': INDEX, 'assets/index-a1b2.js': 'console.log(1)', 'assets/index-a1b2.css': 'body{margin:0}', 'assets/deep/chunk-c3.js': 'export {}', 'assets/face-d4.woff2': 'wOF2', ...files };
  for (const [name, text] of Object.entries(all)) {
    await mkdir(join(root, name, '..'), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}

async function serve(root: string, options: { mediaOrigin?: string; previewFrameSource?: string } = {}) {
  const fx = await createFixture({ bare: true, extra: [panelPage({ distRoot: root, ...options })] });
  return { fx, get: (url: string, headers: Record<string, string> = {}) => fx.server.app.inject({ method: 'GET', url, headers }) };
}

const wrap = (inside: string): string => `<!doctype html><html><head>${inside}</head><body></body></html>`;

const directives = (policy: string): Map<string, string[]> =>
  new Map(policy.split(';').map((part) => part.trim().split(/\s+/u)).filter((p) => p[0] !== undefined && p[0] !== '').map((p) => [p[0] ?? '', p.slice(1)]));

describe('the page', () => {
  it('is served at /panel/ and /panel/index.html, as HTML that is always revalidated', async () => {
    const { fx, get } = await serve(await dist());
    for (const url of ['/panel/', '/panel/index.html']) {
      const response = await get(url);
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(response.headers['cache-control']).toBe('no-cache');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-frame-options']).toBe('DENY');
      expect(response.body).toBe(INDEX);
    }
    await fx.server.close();
  });

  it('answers 304 to a matching ETag', async () => {
    const { fx, get } = await serve(await dist());
    const first = await get('/panel/');
    const etag = String(first.headers['etag']);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/u);
    expect((await get('/panel/', { 'if-none-match': etag })).statusCode).toBe(304);
    expect((await get('/panel/', { 'if-none-match': '"other"' })).statusCode).toBe(200);
    await fx.server.close();
  });

  it('sends /panel to /panel/', async () => {
    const { fx, get } = await serve(await dist());
    const response = await get('/panel');
    expect(response.statusCode).toBe(301);
    expect(response.headers['location']).toBe('/panel/');
    await fx.server.close();
  });
});

describe('the policy', () => {
  it('lets only its own files run and load, and nothing frame it', async () => {
    const { fx, get } = await serve(await dist());
    const policy = directives(String((await get('/panel/')).headers['content-security-policy']));
    expect(policy.get('default-src')).toEqual(["'none'"]);
    expect(policy.get('script-src')).toEqual(["'self'"]);
    expect(policy.get('style-src')).toEqual(["'self'"]);
    expect(policy.get('font-src')).toEqual(["'self'"]);
    expect(policy.get('connect-src')).toEqual(["'self'"]);
    expect(policy.get('img-src')).toEqual(["'self'", 'data:', 'blob:']);
    expect(policy.get('frame-ancestors')).toEqual(["'none'"]);
    expect(policy.get('base-uri')).toEqual(["'none'"]);
    expect(policy.get('object-src')).toEqual(["'none'"]);
    expect(policy.get('form-action')).toEqual(["'none'"]);
    expect(policy.has('script-src-attr') ? policy.get('script-src-attr') : ["'none'"]).toEqual(["'none'"]);
    await fx.server.close();
  });

  it('adds the media host to the pictures it may show, and nothing else', async () => {
    const { fx, get } = await serve(await dist(), { mediaOrigin: 'http://media.stores.localhost:3000' });
    const policy = directives(String((await get('/panel/')).headers['content-security-policy']));
    expect(policy.get('img-src')).toEqual(["'self'", 'data:', 'blob:', 'http://media.stores.localhost:3000']);
    expect(policy.get('script-src')).toEqual(["'self'"]);
    await fx.server.close();
  });

  it('lets the customizer frame the store preview host and nothing else, written once for frames and thumbnails', async () => {
    const source = 'https://*.stores.example';
    const { fx, get } = await serve(await dist(), { mediaOrigin: 'https://media.stores.example', previewFrameSource: source });
    const policy = directives(String((await get('/panel/')).headers['content-security-policy']));
    expect(policy.get('frame-src')).toEqual([source]);
    expect(policy.get('img-src')).toEqual(["'self'", 'data:', 'blob:', 'https://media.stores.example', source]);
    expect(policy.get('default-src')).toEqual(["'none'"]);
    expect(policy.get('script-src')).toEqual(["'self'"]);
    expect(policy.get('frame-ancestors')).toEqual(["'none'"]);
    await fx.server.close();
  });

  it('names no frame-src at all when no preview host is given, so the page frames nothing', async () => {
    const { fx, get } = await serve(await dist());
    expect(String((await get('/panel/')).headers['content-security-policy'])).not.toContain('frame-src');
    await fx.server.close();
  });

  it('refuses a preview source that is wider than one stores domain, since it is written into a header', async () => {
    const root = await dist();
    for (const bad of ['*', 'https://*', 'https://*.com', '*.stores.example', 'https://stores.example', 'https://*.stores.example/path', 'https://*.a.test; script-src *', 'https://*.a.test https://evil.test']) {
      await expect(createFixture({ bare: true, extra: [panelPage({ distRoot: root, previewFrameSource: bad })] }), bad).rejects.toThrow(/preview/u);
    }
  });

  it('refuses a media origin that is not an origin, since it is written into a header', async () => {
    const root = await dist();
    for (const bad of ['media.localhost', 'http://a.test/path', 'http://a.test; script-src *', "http://a.test'", '*']) {
      await expect(createFixture({ bare: true, extra: [panelPage({ distRoot: root, mediaOrigin: bad })] }), bad).rejects.toThrow(/origin/u);
    }
  });
});

describe('the assets', () => {
  it('are served with their own type and kept for a year, since the hash in the name is the version', async () => {
    const { fx, get } = await serve(await dist());
    const cases: readonly (readonly [string, string])[] = [
      ['/panel/assets/index-a1b2.js', 'text/javascript; charset=utf-8'],
      ['/panel/assets/index-a1b2.css', 'text/css; charset=utf-8'],
      ['/panel/assets/deep/chunk-c3.js', 'text/javascript; charset=utf-8'],
      ['/panel/assets/face-d4.woff2', 'font/woff2'],
    ];
    for (const [url, type] of cases) {
      const response = await get(url);
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type']).toBe(type);
      expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
    }
    expect((await get('/panel/assets/index-a1b2.js', { 'if-none-match': String((await get('/panel/assets/index-a1b2.js')).headers['etag']) })).statusCode).toBe(304);
    await fx.server.close();
  });

  it('are only the files of the build: another name, another type, or a way out of the folder is a 404', async () => {
    const { fx, get } = await serve(await dist({ 'assets/index-a1b2.js.map': '{}', 'notes.txt': 'x' }));
    for (const url of ['/panel/assets/nope.js', '/panel/assets/index-a1b2.js.map', '/panel/notes.txt', '/panel/assets/%2e%2e/%2e%2e/package.json', '/panel/assets/..%2findex.html', '/panel/assets/', '/panel/x']) {
      expect((await get(url)).statusCode, url).toBe(404);
    }
    await fx.server.close();
  });

  it('are declared routes of the page surface that anyone may ask: a signed-in page never lives here', async () => {
    const { fx } = await serve(await dist());
    const panel = fx.routes().filter((r) => r.path.startsWith('/panel'));
    expect(panel.map((r) => r.path).toSorted()).toEqual(['/panel', '/panel/', '/panel/assets/deep/chunk-c3.js', '/panel/assets/face-d4.woff2', '/panel/assets/index-a1b2.css', '/panel/assets/index-a1b2.js', '/panel/index.html']);
    for (const route of panel) expect([route.surface, route.access.kind, route.method]).toEqual(['page', 'public', 'GET']);
    await fx.server.close();
  });
});

describe('a build the policy cannot serve', () => {
  it('stops the program when there is no build, and says what to run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'panel-empty-'));
    folders.push(root);
    await expect(createFixture({ bare: true, extra: [panelPage({ distRoot: root })] })).rejects.toThrow(/build:panel/u);
  });

  it('stops the program on an inline script, an inline handler, an inline style or a style attribute', async () => {
    const bad: readonly (readonly [string, string])[] = [
      ['an inline script', wrap('<script>alert(1)</script>')],
      ['an inline module', wrap('<script type="module">import("/x")</script>')],
      ['a handler', wrap('<link rel="stylesheet" href="/a.css" onload="go()">')],
      ['a style element', wrap('<style>body{}</style>')],
      ['a style attribute', wrap('<meta name="a" style="color:red">')],
    ];
    for (const [name, html] of bad) {
      await expect(createFixture({ bare: true, extra: [panelPage({ distRoot: await dist({ 'index.html': html }) })] }), name).rejects.toThrow(/inline/u);
    }
  });

  it('refuses even a JSON data block: the rule stays one line', async () => {
    const html = '<!doctype html><html><head><script type="application/json">{}</script></head><body></body></html>';
    await expect(createFixture({ bare: true, extra: [panelPage({ distRoot: await dist({ 'index.html': html }) })] })).rejects.toThrow(/inline/u);
  });
});

describe('the assets on the wire', () => {
  const BIG = 'export const row = { name: "item", price: 10 };\n'.repeat(4000);

  it('are packed with Brotli or gzip when the browser takes it, each with an etag of its own, and varied on the encoding', async () => {
    const { fx, get } = await serve(await dist({ 'assets/big-e5.js': BIG }));
    const url = '/panel/assets/big-e5.js';
    const plain = await get(url);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers['vary']).toBe('accept-encoding');
    expect(plain.rawPayload.length).toBe(Buffer.byteLength(BIG));
    const gz = await get(url, { 'accept-encoding': 'gzip, deflate' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.rawPayload).toString('utf8')).toBe(BIG);
    expect(gz.rawPayload.length).toBeLessThan(plain.rawPayload.length / 10);
    const br = await get(url, { 'accept-encoding': 'gzip, br' });
    expect(br.headers['content-encoding']).toBe('br');
    expect(brotliDecompressSync(br.rawPayload).toString('utf8')).toBe(BIG);
    expect(br.headers['vary']).toBe('accept-encoding');
    expect(br.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(new Set([plain.headers['etag'], gz.headers['etag'], br.headers['etag']]).size, 'three etags').toBe(3);
    // A 304 is answered for the tag of the packing the browser holds, and a tag of another packing is a fresh answer.
    expect((await get(url, { 'accept-encoding': 'br', 'if-none-match': String(br.headers['etag']) })).statusCode).toBe(304);
    expect((await get(url, { 'accept-encoding': 'br', 'if-none-match': String(gz.headers['etag']) })).statusCode).toBe(200);
    await fx.server.close();
  });

  it('are packed once: the second request is the same bytes', async () => {
    const { fx, get } = await serve(await dist({ 'assets/big-e5.js': BIG }));
    const one = await get('/panel/assets/big-e5.js', { 'accept-encoding': 'br' });
    const two = await get('/panel/assets/big-e5.js', { 'accept-encoding': 'br' });
    expect(two.rawPayload.equals(one.rawPayload)).toBe(true);
    await fx.server.close();
  });

  it('leave fonts as they are', async () => {
    const { fx, get } = await serve(await dist());
    const font = await get('/panel/assets/face-d4.woff2', { 'accept-encoding': 'br, gzip' });
    expect(font.headers['content-encoding']).toBeUndefined();
    expect(font.headers['vary']).toBeUndefined();
    await fx.server.close();
  });
});
