// SEC-4 and threat T-25: a file with an image extension and other content is
// refused, SVG is refused however it is named, and what is kept is served from
// the cookie-less media host as the type it was proved to be, never sniffed,
// in a sandbox. A name the user typed never reaches the filesystem.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createMediaHttp, type MediaHttp } from '../media/http-kit.ts';
import * as f from '../media/images.ts';
import * as r from '../media/real.ts';

let h: MediaHttp;
let storeId: string;
let token: string;
beforeAll(async () => {
  h = await createMediaHttp();
  ({ storeId, token } = await h.member('upload-rules'));
});
afterAll(async () => {
  await h.close();
});

const VIEW = z.object({ id: z.string(), url: z.string(), contentType: z.string() });
const CODE = z.object({ code: z.string() });

interface Case {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly code: string;
  readonly contentType: string | undefined;
}
const c = (name: string, bytes: Uint8Array, filename: string, code: string, contentType?: string): Case => ({ name, bytes, filename, code, contentType });

const send = (bytes: Uint8Array, filename: string, contentType = 'application/octet-stream') =>
  h.call('POST', `/v1/stores/${storeId}/media`, { token, body: bytes, headers: { 'content-type': contentType, 'x-filename': encodeURIComponent(filename) } });

async function kept(): Promise<number> {
  const rows = await h.rig.td.admin.query<{ n: number }>('SELECT count(*)::int AS n FROM media_objects WHERE store_id = $1', [storeId]);
  return rows.rows[0]?.n ?? -1;
}

describe('SEC-4: refused, and nothing is kept', () => {
  const POLYGLOT_HTML = new TextEncoder().encode('<!doctype html><script>alert(document.cookie)</script>');
  const cases: readonly Case[] = [
    c('html with a png extension', POLYGLOT_HTML, 'photo.png', 'media.unsupported_type'),
    c('html with a jpg extension and an image type', POLYGLOT_HTML, 'photo.jpg', 'media.unsupported_type', 'image/jpeg'),
    c('a script with a png extension', new TextEncoder().encode('alert(1)'), 'photo.png', 'media.unsupported_type'),
    c('an executable with a jpg extension', f.exe(), 'photo.jpg', 'media.unsupported_type'),
    c('a real png with a php extension', f.png(10, 10), 'photo.php', 'media.type_mismatch'),
    c('a real png with an html extension', f.png(10, 10), 'photo.html', 'media.type_mismatch'),
    c('a real jpeg with a png extension', f.jpeg(10, 10), 'photo.png', 'media.type_mismatch'),
    c('an svg', f.svg(), 'logo.svg', 'media.svg_refused'),
    c('an svg with a png extension', f.svg(), 'logo.png', 'media.svg_refused'),
    c('an svg with a png extension and a png type', f.svg(), 'logo.png', 'media.svg_refused', 'image/png'),
    c('an svg with an xml prolog', f.svgWithProlog(), 'logo.jpg', 'media.svg_refused'),
    c('an svg in UTF-16', f.svgUtf16(), 'logo.webp', 'media.svg_refused'),
    c('an svg that says so by its type', f.svg(), 'logo', 'media.svg_refused', 'image/svg+xml'),
    c('a png with an svg extension', f.png(10, 10), 'logo.svg', 'media.svg_refused'),
    c('a compressed svg', f.svg(), 'logo.svgz', 'media.svg_refused'),
    c('a font that is not woff2', new Uint8Array([0, 1, 0, 0, ...f.zeros(60)]), 'cairo.ttf', 'media.unsupported_type'),
  ];

  it.each(cases)('$name', async ({ bytes, filename, code, contentType }) => {
    const reply = await send(bytes, filename, contentType);
    expect(reply.status).toBe(400);
    expect(CODE.parse(reply.json()).code).toBe(code);
    expect(await kept()).toBe(0);
    await expect(readdir(join(h.rig.dir, storeId))).rejects.toThrow();
  });
});

describe('SEC-4: what is kept is judged by its bytes and served as what it is', () => {
  it('a png carrying a script after its end is kept as a png, and sent as a png, nosniff, in a sandbox', async () => {
    const polyglot = new Uint8Array([...f.png(20, 20), ...new TextEncoder().encode('<script>alert(1)</script>')]);
    const reply = await send(polyglot, 'photo.png');
    expect(reply.status).toBe(201);
    const path = new URL(VIEW.parse(reply.json()).url).pathname;
    const served = await h.host('media.stores.test', path);
    expect(served.headers['content-type']).toBe('image/png');
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    expect(String(served.headers['content-security-policy'])).toContain('sandbox');
    expect(served.headers['set-cookie']).toBeUndefined();
    // The picture is re-encoded: what followed its end is not in what is served.
    expect(served.body.includes('<script>')).toBe(false);
    expect((await r.inspect(served.body)).format).toBe('png');
  });

  it('a phone photo is served without its GPS position, its maker, its XMP packet or its comment', async () => {
    const reply = await send(await r.photo({ orientation: 6 }), 'IMG_0001.JPG');
    expect(reply.status).toBe(201);
    const served = await h.host('media.stores.test', new URL(VIEW.parse(reply.json()).url).pathname);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('image/jpeg');
    const meta = await r.inspect(served.body);
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    for (const secret of Object.values(r.SECRETS)) expect(r.contains(served.body, secret), secret).toBe(false);
    expect(r.contains(served.body, 'Exif')).toBe(false);
  });

  it('a name with a path in it never reaches the filesystem: the file is under the store and its hash', async () => {
    for (const [n, name] of ['../../../etc/passwd.png', '..\\..\\windows\\x.png', '/etc/cron.d/x.png', 'a/b/c.png', 'a\u0000.png', '%2e%2e%2f.png'].entries()) {
      const reply = await send(f.png(30 + n, 30 + n), name);
      expect(reply.status, name).toBe(n === 4 ? 400 : 201);
    }
    const entries = await readdir(h.rig.dir, { recursive: true });
    for (const entry of entries) expect(entry, entry).toMatch(/^[0-9a-f-]{36}(\/[0-9a-f]{64})?$/u);
    expect(await readdir(join(h.rig.dir, storeId))).toHaveLength(7);
  });

  it('what the database keeps never holds the name the user gave', async () => {
    await send(f.png(77, 77), 'my-secret-name-<script>.png');
    const rows = await h.rig.td.admin.query('SELECT * FROM media_objects WHERE store_id = $1', [storeId]);
    expect(JSON.stringify(rows.rows)).not.toContain('secret-name');
  });
});

describe('SEC-4: a type the server does not read as a body', () => {
  it('a png that says it is html is not even read', async () => {
    const before = await kept();
    const reply = await send(f.png(10, 10), 'photo.png', 'text/html');
    expect(reply.status).toBe(415);
    expect(await kept()).toBe(before);
  });
});
