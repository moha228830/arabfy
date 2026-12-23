// The merchant page as the server sends it (spec 13.1, 17; SEC-14, server half).
// The policy is computed from the page's own text: the tests recompute each hash
// their own way and compare, and change a script on a temporary copy to watch the
// policy follow. The browser half (the page runs with no violation, a script
// without its hash does not) is test/web/page.browser.test.ts.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { merchantPage } from '../../src/modules/compat/http/routes.ts';
import { createFixture } from '../support/http-fixture.ts';

const WEB = fileURLToPath(new URL('../../apps/web/', import.meta.url));

async function serve(webRoot: string, options: { brand?: string; frameSources?: string[] } = {}) {
  const fx = await createFixture({ bare: true, extra: [merchantPage({ webRoot, ...options })] });
  const get = (url: string, headers: Record<string, string> = {}) => fx.server.app.inject({ method: 'GET', url, headers });
  return { fx, get };
}

/** The text between `<script>` and `</script>` of each script with no src, found by splitting rather than by the server's pattern. */
function inlineScriptTexts(html: string): string[] {
  const texts: string[] = [];
  for (const piece of html.split('<script').slice(1)) {
    const open = piece.indexOf('>');
    const head = piece.slice(0, open);
    if (/\bsrc=/u.test(head)) continue;
    texts.push(piece.slice(open + 1, piece.indexOf('</script>')));
  }
  return texts;
}

const hashOf = (text: string): string => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

function directive(policy: string, name: string): string[] {
  const found = policy.split(';').map((part) => part.trim().split(/\s+/u)).find((parts) => parts[0] === name);
  return found === undefined ? [] : found.slice(1);
}

describe('the page', () => {
  // The owner opened the builder on the admin's address and every store preview read «refused to connect»: a preview
  // lets itself be framed by the platform's address only.
  it("is not offered on the admin's host: its root goes to the admin page", async () => {
    const urls = { platformDomain: 'platform.test', storesDomain: 'stores.test' };
    const fx = await createFixture({ bare: true, extra: [merchantPage({ webRoot: WEB, urls })] });
    try {
      const get = (host: string, url: string) => fx.server.app.inject({ method: 'GET', url, headers: { host } });
      for (const path of ['/', '/index.html']) {
        const admin = await get('admin.platform.test', path);
        expect([admin.statusCode, admin.headers.location]).toEqual([302, '/admin/']);
      }
      const platform = await get('platform.test', '/');
      expect(platform.statusCode).toBe(200);
      expect(platform.body).toContain('<html');
    } finally {
      await fx.server.close();
    }
  });

  it('is index.html as it is, at / and at /index.html', async () => {
    const { fx, get } = await serve(WEB);
    const file = await readFile(join(WEB, 'index.html'), 'utf8');
    for (const url of ['/', '/index.html']) {
      const reply = await get(url);
      expect(reply.statusCode, url).toBe(200);
      expect(reply.body, url).toBe(file);
      expect(reply.headers['content-type']).toBe('text/html; charset=utf-8');
    }
    await fx.server.close();
  });

  it('is revalidated on every visit and can be answered 304', async () => {
    const { fx, get } = await serve(WEB);
    const first = await get('/');
    expect(first.headers['cache-control']).toBe('no-cache');
    const etag = String(first.headers['etag']);
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/u);
    const again = await get('/', { 'if-none-match': etag });
    expect([again.statusCode, again.body]).toEqual([304, '']);
    await fx.server.close();
  });

  it('refuses to be framed and sends no referrer', async () => {
    const { fx, get } = await serve(WEB);
    const reply = await get('/');
    expect(reply.headers['x-frame-options']).toBe('DENY');
    expect(reply.headers['referrer-policy']).toBe('no-referrer');
    expect(directive(String(reply.headers['content-security-policy']), 'frame-ancestors')).toEqual(["'none'"]);
    await fx.server.close();
  });

  it('wears its brand on the root element when it has one, and refuses a brand that is not a plain word', async () => {
    const { fx, get } = await serve(WEB, { brand: 'snoonu' });
    expect((await get('/')).body).toContain('<html data-brand="snoonu" ');
    await fx.server.close();
    await expect(serve(WEB, { brand: '"><script>' })).rejects.toThrow(/brand/u);
  });
});

const page = (script: string): string => `<!doctype html><html lang="ar"><head><script>${script}</script></head><body onclick="go()"></body></html>`;

describe('the policy of the page (SEC-14)', () => {
  it('lets each inline script run by the hash of its own text, and nothing else inline', async () => {
    const { fx, get } = await serve(WEB);
    const reply = await get('/');
    const sources = directive(String(reply.headers['content-security-policy']), 'script-src');
    const texts = inlineScriptTexts(reply.body);
    expect(texts).toHaveLength(4);
    for (const text of texts) expect(sources, 'an inline script without its hash').toContain(hashOf(text));
    expect(sources.filter((source) => source.startsWith("'sha256-"))).toHaveLength(texts.length);
    expect(sources).toContain("'self'");
    for (const unsafe of ["'unsafe-inline'", "'unsafe-eval'", '*', 'data:', 'blob:', 'https:', 'http:']) expect(sources).not.toContain(unsafe);
    await fx.server.close();
  });

  it('lets the one inline handler run by its hash, and no other', async () => {
    const { fx, get } = await serve(WEB);
    const policy = String((await get('/')).headers['content-security-policy']);
    const attr = directive(policy, 'script-src-attr');
    expect(attr).toEqual(["'unsafe-hashes'", hashOf('location.reload()')]);
    await fx.server.close();
  });

  it('allows nothing it does not need: no object, no foreign base, no foreign form target', async () => {
    const { fx, get } = await serve(WEB);
    const policy = String((await get('/')).headers['content-security-policy']);
    expect(directive(policy, 'default-src')).toEqual(["'none'"]);
    expect(directive(policy, 'object-src')).toEqual(["'none'"]);
    expect(directive(policy, 'base-uri')).toEqual(["'none'"]);
    expect(directive(policy, 'form-action')).toEqual(["'self'"]);
    expect(directive(policy, 'connect-src')).toEqual(["'self'"]);
    expect(directive(policy, 'frame-src')).toEqual(["'none'"]);
    await fx.server.close();
  });

  it('names the preview origins as the only frames, when it is given them', async () => {
    const { fx, get } = await serve(WEB, { frameSources: ['https://*.stores.example.test'] });
    expect(directive(String((await get('/')).headers['content-security-policy']), 'frame-src')).toEqual(['https://*.stores.example.test']);
    await fx.server.close();
  });

  it('is computed from the files, not remembered: a changed script gets a new hash and the old one is gone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'compat-page-'));
    await writeFile(join(dir, 'index.html'), page('window.a = 1;'));
    const first = await serve(dir);
    const before = directive(String((await first.get('/')).headers['content-security-policy']), 'script-src');
    await first.fx.server.close();
    expect(before).toContain(hashOf('window.a = 1;'));
    await writeFile(join(dir, 'index.html'), page('window.a = 2;'));
    const second = await serve(dir);
    const after = directive(String((await second.get('/')).headers['content-security-policy']), 'script-src');
    await second.fx.server.close();
    expect(after).toContain(hashOf('window.a = 2;'));
    expect(after).not.toContain(hashOf('window.a = 1;'));
  });

  it('hashes a script as a browser reads it: line ends folded to LF', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'compat-page-'));
    await writeFile(join(dir, 'index.html'), '<!doctype html><html><head><script>a();\r\nb();\r\n</script></head></html>');
    const { fx, get } = await serve(dir);
    expect(directive(String((await get('/')).headers['content-security-policy']), 'script-src')).toContain(hashOf('a();\nb();\n'));
    await fx.server.close();
  });

  it('has no handler hash at all when the page has no handler', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'compat-page-'));
    await writeFile(join(dir, 'index.html'), '<!doctype html><html><head><script>var s = "<a onclick=\\"x()\\">";</script></head></html>');
    const { fx, get } = await serve(dir);
    const policy = String((await get('/')).headers['content-security-policy']);
    expect(directive(policy, 'script-src-attr')).toEqual(["'none'"]);
    await fx.server.close();
  });
});

describe('the files the page loads', () => {
  const TYPES: readonly [string, string][] = [
    ['/sawiha-2026.css', 'text/css; charset=utf-8'],
    ['/build-2026.js', 'text/javascript; charset=utf-8'],
    ['/i18n.js', 'text/javascript; charset=utf-8'],
    ['/i18n/page-shell.js', 'text/javascript; charset=utf-8'],
    ['/fonts/estedad-400.woff2', 'font/woff2'],
    ['/brand/snoonu-build.png', 'image/png'],
  ];

  it.each(TYPES)('%s is served as %s, untouched, and may not be sniffed', async (path, type) => {
    const { fx, get } = await serve(WEB);
    const reply = await get(path);
    expect(reply.statusCode).toBe(200);
    expect(reply.headers['content-type']).toBe(type);
    expect(reply.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(reply.rawPayload, await readFile(join(WEB, path.slice(1))))).toBe(0);
    await fx.server.close();
  });

  it('revalidates code and styles, and keeps fonts and marks for a week and a day', async () => {
    const { fx, get } = await serve(WEB);
    expect((await get('/dom.js')).headers['cache-control']).toBe('no-cache');
    expect((await get('/fonts/inter-400.woff2')).headers['cache-control']).toBe('public, max-age=604800');
    expect((await get('/brand/snoonu-mascot.png')).headers['cache-control']).toBe('public, max-age=86400');
    await fx.server.close();
  });

  it('serves every file the page names in its own markup and its module imports', async () => {
    const { fx, get } = await serve(WEB);
    const html = await readFile(join(WEB, 'index.html'), 'utf8');
    const named = new Set<string>();
    for (const match of html.matchAll(/(?:src|href)="(\/[A-Za-z0-9_./-]+\.(?:js|css))"/gu)) named.add(match[1] ?? '');
    for (const match of html.matchAll(/(?:from|import\()\s*'(\/[A-Za-z0-9_./-]+\.js)'/gu)) named.add(match[1] ?? '');
    expect(named.size).toBeGreaterThan(15);
    for (const path of named) expect([path, (await get(path)).statusCode], path).toEqual([path, 200]);
    await fx.server.close();
  });

  it('serves nothing that belongs to another page or to no page, and answers {error} for it', async () => {
    const { fx, get } = await serve(WEB);
    const others = [
      '/super.html', '/super.js', '/super.css', '/super-billing.js', '/guide.html', '/guide.js', '/guide.css', '/admin-mfa.js',
      '/UPSTREAM', '/CHANGES.md', '/fonts/OFL.txt', '/logos/stripe.svg', '/guide/guide-ar.pdf', '/index.html.bak',
      '/../package.json', '/%2e%2e/package.json', '/fonts/', '/i18n/', '/nope.js',
    ];
    for (const path of others) {
      const reply = await get(path);
      expect([path, reply.statusCode], path).toEqual([path, 404]);
    }
    await fx.server.close();
  });

  it('declares each file as its own public route, on the page surface', async () => {
    const { fx } = await serve(WEB);
    const routes = fx.routes();
    expect(routes.length).toBeGreaterThanOrEqual(60);
    for (const route of routes) {
      expect(route.access.kind, route.key).toBe('public');
      expect(route.method, route.key).toBe('GET');
      expect(route.surface, route.key).toBe('page');
    }
    await fx.server.close();
  });

  it('serves from each folder only the kind of file that folder holds', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'compat-page-'));
    await writeFile(join(dir, 'index.html'), '<!doctype html><html><head></head></html>');
    await mkdir(join(dir, 'fonts'));
    await writeFile(join(dir, 'fonts', 'a.woff2'), 'x');
    await writeFile(join(dir, 'fonts', 'a.txt'), 'x');
    await mkdir(join(dir, 'brand'));
    await mkdir(join(dir, 'i18n'));
    const { fx, get } = await serve(dir);
    expect((await get('/fonts/a.woff2')).statusCode).toBe(200);
    expect((await get('/fonts/a.txt')).statusCode).toBe(404);
    await fx.server.close();
  });
});

describe('the page’s text on the wire (audit 22)', () => {
  const NAME = '/i18n/server-3.js';

  it('is sent packed, smaller, with an etag of its own, to a browser that accepts it, and plain to one that does not', async () => {
    const { fx, get } = await serve(WEB);
    const plain = await get(NAME);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers['vary']).toBe('accept-encoding');
    const size = plain.rawPayload.length;
    const gz = await get(NAME, { 'accept-encoding': 'gzip, deflate' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.rawPayload).equals(plain.rawPayload), 'the same bytes once unpacked').toBe(true);
    expect(gz.rawPayload.length).toBeLessThan(size / 3);
    const br = await get(NAME, { 'accept-encoding': 'gzip, deflate, br' });
    expect(br.headers['content-encoding']).toBe('br');
    expect(brotliDecompressSync(br.rawPayload).equals(plain.rawPayload)).toBe(true);
    expect(new Set([plain.headers['etag'], gz.headers['etag'], br.headers['etag']]).size, 'three etags').toBe(3);
    const again = await get(NAME, { 'accept-encoding': 'br', 'if-none-match': String(br.headers['etag']) });
    expect(again.statusCode).toBe(304);
    await fx.server.close();
  });

  it('leaves fonts as they are', async () => {
    const { fx, get } = await serve(WEB);
    const reply = await get('/fonts/tajawal-400-arabic.woff2', { 'accept-encoding': 'br, gzip' });
    expect(reply.headers['content-encoding']).toBeUndefined();
    expect(reply.headers['vary']).toBeUndefined();
    await fx.server.close();
  });
});
