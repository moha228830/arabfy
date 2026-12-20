// The media routes over HTTP: upload (raw body and headers, no multipart),
// list, delete, who may call each, and what a refusal says in each language.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MAX_IMAGE_BYTES } from '../../src/modules/media/domain/limits.ts';
import { MEDIA_MESSAGES } from '../../src/modules/media/http/messages.ts';
import { listFilesRecursive } from '../support/list-files.ts';
import * as f from './images.ts';
import * as real from './real.ts';
import { createMediaHttp, type MediaHttp } from './http-kit.ts';

let h: MediaHttp;
beforeAll(async () => {
  h = await createMediaHttp();
});
afterAll(async () => {
  await h.close();
});

const OCTET = { 'content-type': 'application/octet-stream' };
const upload = (token: string | undefined, storeId: string, bytes: Uint8Array, filename = 'a.png', headers: Record<string, string> = {}, path = 'media') =>
  h.call('POST', `/v1/stores/${storeId}/${path}`, { ...(token === undefined ? {} : { token }), body: bytes, headers: { ...OCTET, 'x-filename': encodeURIComponent(filename), ...headers } });

const VIEW = z.object({
  id: z.string(),
  kind: z.string(),
  contentType: z.string(),
  byteSize: z.number(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  sha256: z.string(),
  url: z.string(),
  createdAt: z.string(),
});
const PAGE = z.object({ items: z.array(VIEW), next: z.string().optional() });
const MESSAGE = z.object({ message: z.string() });
const viewOf = (json: unknown) => VIEW.parse(json);

describe('the routes are declared with their scopes', () => {
  it('lists, uploads, uploads for the theme, and deletes', () => {
    const declared = Object.fromEntries(h.api.routes().map((r) => [r.key, r.access.kind === 'store' ? r.access.scope : r.access.kind]));
    expect(declared).toEqual({
      'GET /v1/stores/:storeId/media': 'read_products',
      'POST /v1/stores/:storeId/media': 'write_products',
      'POST /v1/stores/:storeId/theme-media': 'write_themes',
      'DELETE /v1/stores/:storeId/media/:mediaId': 'write_products',
    });
  });
});

describe('POST /v1/stores/:storeId/media', () => {
  it('keeps a picture and says where it is', async () => {
    const { storeId, token } = await h.member('up-1');
    const bytes = f.png(640, 480);
    const reply = await upload(token, storeId, bytes, 'صورة المنتج.png');
    expect(reply.status).toBe(201);
    const media = viewOf(reply.json());
    expect(media).toMatchObject({ kind: 'image', contentType: 'image/png', width: 640, height: 480 });
    expect(media.byteSize).toBeGreaterThan(0);
    expect(media.url).toBe(`https://media.stores.test/${storeId}/${media.id}.png`);
    expect(media.sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(Object.keys(media).toSorted()).toEqual(['byteSize', 'contentType', 'createdAt', 'height', 'id', 'kind', 'sha256', 'url', 'width']);
  });

  it('answers 200 with the same file for the same bytes', async () => {
    const { storeId, token } = await h.member('up-2');
    const first = await upload(token, storeId, await real.picture('jpeg', 50, 50), 'a.jpg');
    const second = await upload(token, storeId, await real.picture('jpeg', 50, 50), 'other-name.jpeg');
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(viewOf(second.json()).id).toBe(viewOf(first.json()).id);
  });

  it('takes the content type of the picture itself as well as octet-stream', async () => {
    const { storeId, token } = await h.member('up-3');
    const reply = await upload(token, storeId, await real.picture('webp', 20, 20), 'a.webp', { 'content-type': 'image/webp' });
    expect(reply.status).toBe(201);
    const font = await upload(token, storeId, f.woff2(), 'a.woff2', { 'content-type': 'font/woff2' });
    expect(viewOf(font.json())).toMatchObject({ kind: 'font', width: null, height: null });
  });

  it.each([
    ['an svg that says so', f.svg(), 'a.svg', { 'content-type': 'image/svg+xml' }, 'media.svg_refused'],
    ['an svg dressed as a png', f.svg(), 'a.png', {}, 'media.svg_refused'],
    ['a png named .jpg', f.png(10, 10), 'a.jpg', {}, 'media.type_mismatch'],
    ['html named .png', f.html(), 'a.png', {}, 'media.unsupported_type'],
    ['a picture that is too wide', f.png(4097, 10), 'a.png', {}, 'media.too_many_pixels'],
    ['a picture that declares another type', f.png(10, 10), 'a.png', { 'content-type': 'image/jpeg' }, 'media.type_mismatch'],
  ])('refuses %s with %s', async (_name, bytes, filename, headers, code) => {
    const { storeId, token } = await h.member(`up-r-${String(Math.random()).slice(2, 10)}`);
    const reply = await upload(token, storeId, bytes, filename, headers);
    expect(reply.status).toBe(400);
    expect(reply.json()).toMatchObject({ code });
  });

  it('says why in the language asked for', async () => {
    const { storeId, token } = await h.member('up-lang');
    const ar = await upload(token, storeId, f.svg(), 'a.svg');
    const en = await upload(token, storeId, f.svg(), 'a.svg', { 'accept-language': 'en' });
    expect(MESSAGE.parse(ar.json()).message).toBe(MEDIA_MESSAGES.ar['media.svg_refused']);
    expect(MESSAGE.parse(en.json()).message).toBe(MEDIA_MESSAGES.en['media.svg_refused']);
  });

  it('refuses a body over the cap before it is judged, and one that is not a body', async () => {
    const { storeId, token } = await h.member('up-big');
    const big = await upload(token, storeId, f.png(10, 10, MAX_IMAGE_BYTES + 1), 'a.png');
    expect(big.status).toBe(413);
    expect(big.json()).toMatchObject({ code: 'request.too_large' });
    const empty = await upload(token, storeId, new Uint8Array(), 'a.png');
    expect(empty.json()).toMatchObject({ code: 'media.empty' });
    const json = await h.call('POST', `/v1/stores/${storeId}/media`, { token, body: '{"a":1}', headers: { 'content-type': 'application/json', 'x-filename': 'a.png' } });
    expect(json.json()).toMatchObject({ code: 'request.invalid' });
    const form = await h.call('POST', `/v1/stores/${storeId}/media`, { token, body: '--x\r\n', headers: { 'content-type': 'multipart/form-data; boundary=x', 'x-filename': 'a.png' } });
    expect(form.status).toBe(415);
  });

  it.each([
    ['no file name', undefined],
    ['a name that is not percent-encoded text', '%E0%A4%A'],
    ['an empty name', ''],
    ['a name of more than 255 characters', `${'a'.repeat(260)}.png`],
  ])('refuses %s', async (_name, header) => {
    const { storeId, token } = await h.member(`up-n-${String(Math.random()).slice(2, 8)}`);
    const headers: Record<string, string> = { ...OCTET };
    if (header !== undefined) headers['x-filename'] = header;
    const reply = await h.call('POST', `/v1/stores/${storeId}/media`, { token, body: f.png(10, 10), headers });
    expect(reply.status).toBe(400);
    expect(reply.json()).toMatchObject({ code: 'media.filename_invalid' });
  });

  it('is for signed-in people who hold write_products, in their own store', async () => {
    const owner = await h.member('who-1');
    const other = await h.member('who-2');
    const reader = await h.member('who-3', ['read_products', 'read_themes']);
    expect((await upload(undefined, owner.storeId, f.png(10, 10))).status).toBe(401);
    expect((await upload('not-a-token', owner.storeId, f.png(10, 10))).status).toBe(401);
    expect((await upload(other.token, owner.storeId, f.png(10, 10))).status).toBe(404);
    expect((await upload(reader.token, reader.storeId, f.png(10, 10))).status).toBe(403);
  });
});

describe('POST /v1/stores/:storeId/theme-media', () => {
  it('is for those who write themes, and not for those who only write products', async () => {
    const theme = await h.member('theme-1', ['write_themes', 'read_themes']);
    const products = await h.member('theme-2', ['write_products']);
    expect((await upload(theme.token, theme.storeId, f.png(10, 10), 'logo.png', {}, 'theme-media')).status).toBe(201);
    expect((await upload(products.token, products.storeId, f.png(10, 10), 'logo.png', {}, 'theme-media')).status).toBe(403);
    // The product route is not theirs: a route holds one scope.
    expect((await upload(theme.token, theme.storeId, f.png(11, 11), 'logo.png')).status).toBe(403);
  });
});

describe('GET /v1/stores/:storeId/media', () => {
  it('lists newest first with a cursor for the next page', async () => {
    const { storeId, token } = await h.member('list-1');
    const ids: string[] = [];
    for (let n = 1; n <= 3; n += 1) {
      h.rig.clock.advance(1000);
      ids.push(viewOf((await upload(token, storeId, f.png(n, n))).json()).id);
    }
    const first = await h.call('GET', `/v1/stores/${storeId}/media?limit=2`, { token });
    const page = PAGE.parse(first.json());
    expect(page.items.map((m) => m.id)).toEqual([ids[2], ids[1]]);
    expect(page.next).toBe(ids[1]);
    const second = PAGE.parse((await h.call('GET', `/v1/stores/${storeId}/media?limit=2&after=${page.next ?? ''}`, { token })).json());
    expect(second.items.map((m) => m.id)).toEqual([ids[0]]);
    expect(second.next ?? null).toBeNull();
  });

  it.each(['limit=0', 'limit=-1', 'limit=abc', 'limit=1000', 'after=nope', 'after=', 'extra=1'])('refuses the query %s', async (query) => {
    const { storeId, token } = await h.member(`list-q-${String(Math.random()).slice(2, 8)}`);
    expect((await h.call('GET', `/v1/stores/${storeId}/media?${query}`, { token })).status).toBe(400);
  });

  it('is for readers of products, in their own store', async () => {
    const mine = await h.member('list-2', ['read_products']);
    const nothing = await h.member('list-3', ['write_content']);
    expect((await h.call('GET', `/v1/stores/${mine.storeId}/media`, { token: mine.token })).status).toBe(200);
    expect((await h.call('GET', `/v1/stores/${nothing.storeId}/media`, { token: nothing.token })).status).toBe(403);
    expect((await h.call('GET', `/v1/stores/${mine.storeId}/media`, { token: nothing.token })).status).toBe(404);
    expect((await h.call('GET', `/v1/stores/${mine.storeId}/media`)).status).toBe(401);
  });
});

describe('DELETE /v1/stores/:storeId/media/:mediaId', () => {
  it('deletes, and then the file is not there', async () => {
    const { storeId, token } = await h.member('del-1');
    const media = viewOf((await upload(token, storeId, f.png(30, 30))).json());
    expect((await h.call('DELETE', `/v1/stores/${storeId}/media/${media.id}`, { token })).status).toBe(204);
    expect((await h.host('media.stores.test', new URL(media.url).pathname)).status).toBe(404);
    const again = await h.call('DELETE', `/v1/stores/${storeId}/media/${media.id}`, { token });
    expect(again.status).toBe(404);
    expect(again.json()).toMatchObject({ code: 'media.not_found' });
    expect((await h.call('DELETE', `/v1/stores/${storeId}/media/not-an-id`, { token })).status).toBe(404);
  });

  it('cannot delete another store\'s file', async () => {
    const a = await h.member('del-a');
    const b = await h.member('del-b');
    const media = viewOf((await upload(a.token, a.storeId, f.png(31, 31))).json());
    expect((await h.call('DELETE', `/v1/stores/${a.storeId}/media/${media.id}`, { token: b.token })).status).toBe(404);
    expect((await h.call('DELETE', `/v1/stores/${b.storeId}/media/${media.id}`, { token: b.token })).status).toBe(404);
    expect((await h.host('media.stores.test', new URL(media.url).pathname)).status).toBe(200);
  });

  it('is not for someone who writes only themes', async () => {
    const s = await h.member('del-theme', ['write_themes', 'read_products']);
    const media = viewOf((await upload(s.token, s.storeId, f.png(32, 32), 'a.png', {}, 'theme-media')).json());
    expect((await h.call('DELETE', `/v1/stores/${s.storeId}/media/${media.id}`, { token: s.token })).status).toBe(403);
  });

  it('every write leaves an audit line naming the route', async () => {
    const { storeId, token } = await h.member('audited');
    await upload(token, storeId, f.png(40, 40));
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.audit.entries.some((e) => e.action === 'POST /v1/stores/:storeId/media' && e.outcome === 'ok')).toBe(true);
  });
});

describe('the words of every refusal', () => {
  const root = fileURLToPath(new URL('../../src/modules/media/', import.meta.url));
  const codes = async (): Promise<string[]> => {
    const found = new Set<string>();
    for (const file of (await listFilesRecursive(root)).filter((p) => p.endsWith('.ts'))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/'(media\.[a-z_]+)'/gu)) found.add(match[1] ?? '');
    }
    return [...found];
  };
  // Raised as a 500: the words of an internal error never leave the server.
  const INTERNAL = new Set(['media.blob_key_invalid', 'media.derivative_key_invalid', 'media.unreadable_row', 'media.insert_raced']);

  it('have a sentence in both languages, and no sentence is dead', async () => {
    const raised = (await codes()).filter((c) => !INTERNAL.has(c)).toSorted();
    expect(raised.length).toBeGreaterThan(8);
    for (const code of raised) {
      expect(MEDIA_MESSAGES.ar[code], `ar ${code}`).toBeTruthy();
      expect(MEDIA_MESSAGES.en[code], `en ${code}`).toBeTruthy();
    }
    expect(Object.keys(MEDIA_MESSAGES.ar).toSorted()).toEqual(raised);
    expect(Object.keys(MEDIA_MESSAGES.en).toSorted()).toEqual(raised);
  });
});
