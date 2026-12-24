// The media use cases on a real database and a real folder: what an upload
// keeps, that the same bytes are one row, listing and deleting, and the rules of
// who may (spec 8) and of which store (TEN: another store's file is not there).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Scope } from '../../src/kernel/actor.ts';
import { AppError } from '../../src/kernel/errors.ts';
import { mediaUrl } from '../../src/modules/media/application/url.ts';
import { createMediaRig, URLS, type MediaRig } from './kit.ts';
import * as f from './images.ts';
import * as r from './real.ts';

let rig: MediaRig;
beforeAll(async () => {
  rig = await createMediaRig();
});
afterAll(async () => {
  await rig.close();
});

async function codeOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (error instanceof AppError) return `${error.kind}:${error.code}`;
    throw error;
  }
  throw new Error('expected a refusal');
}

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

describe('upload', () => {
  it('keeps a picture: a row with its facts, and the bytes in the folder under store and hash', async () => {
    const { id, actor } = await rig.store('keeper');
    const bytes = f.png(300, 200);
    const { media, created } = await rig.service.upload(actor, id, { bytes, filename: 'lamp.png' });
    expect(created).toBe(true);
    // What is kept is the picture as the encoder wrote it: its size and hash are those of the stored file.
    const stored = await readFile(join(rig.dir, id, media.sha256));
    expect(sha(stored)).toBe(media.sha256);
    expect(media).toMatchObject({ kind: 'image', contentType: 'image/png', byteSize: stored.byteLength, width: 300, height: 200, storageKey: `${id}/${media.sha256}` });
    expect(media.createdAt).toEqual(rig.clock.now());
    const row = await rig.td.admin.query('SELECT kind, content_type, byte_size, width, height, sha256, storage_key FROM media_objects WHERE store_id = $1 AND id = $2', [id, media.id]);
    expect(row.rows[0]).toEqual({ kind: 'image', content_type: 'image/png', byte_size: stored.byteLength, width: 300, height: 200, sha256: media.sha256, storage_key: `${id}/${media.sha256}` });
  });

  it('keeps a font with no size', async () => {
    const { id, actor } = await rig.store('fonter');
    const { media } = await rig.service.upload(actor, id, { bytes: f.woff2(), filename: 'cairo.woff2' });
    expect(media).toMatchObject({ kind: 'font', contentType: 'font/woff2', width: undefined, height: undefined });
  });

  it('the same bytes twice are one row and one file, and the second answer says so', async () => {
    const { id, actor } = await rig.store('twice');
    const bytes = await r.picture('jpeg', 100, 100);
    const first = await rig.service.upload(actor, id, { bytes, filename: 'a.jpg' });
    const second = await rig.service.upload(actor, id, { bytes, filename: 'b.jpeg' });
    expect(second.created).toBe(false);
    expect(second.media.id).toBe(first.media.id);
    expect(await readdir(join(rig.dir, id))).toEqual([first.media.sha256]);
    const count = await rig.td.admin.query('SELECT count(*)::int AS n FROM media_objects WHERE store_id = $1', [id]);
    expect(count.rows[0]).toEqual({ n: 1 });
  });

  it('two stores uploading the same bytes each get a row and a file of their own', async () => {
    const a = await rig.store('same-a');
    const b = await rig.store('same-b');
    const bytes = await r.picture('gif', 10, 10);
    const one = await rig.service.upload(a.actor, a.id, { bytes, filename: 'x.gif' });
    const two = await rig.service.upload(b.actor, b.id, { bytes, filename: 'x.gif' });
    expect(two.created).toBe(true);
    expect(two.media.id).not.toBe(one.media.id);
    expect(one.media.storageKey).not.toBe(two.media.storageKey);
    await rig.service.remove(a.actor, a.id, one.media.id);
    expect(await rig.service.open(b.id, two.media.id)).toBeDefined();
  });

  it('a refused file leaves no row and no file', async () => {
    const { id, actor } = await rig.store('refused');
    expect(await codeOf(rig.service.upload(actor, id, { bytes: f.svg(), filename: 'a.png' }))).toBe('invalid:media.svg_refused');
    expect(await codeOf(rig.service.upload(actor, id, { bytes: f.png(10, 10), filename: 'a.jpg' }))).toBe('invalid:media.type_mismatch');
    expect(await codeOf(rig.service.upload(actor, id, { bytes: f.png(5000, 10), filename: 'a.png' }))).toBe('invalid:media.too_many_pixels');
    const count = await rig.td.admin.query('SELECT count(*)::int AS n FROM media_objects WHERE store_id = $1', [id]);
    expect(count.rows[0]).toEqual({ n: 0 });
    await expect(readdir(join(rig.dir, id))).rejects.toThrow();
  });

  it('the database itself refuses what the rules never let in', async () => {
    const { id } = await rig.store('db-rules');
    const bad = (type: string, kind: string, w: number | null, h: number | null): Promise<unknown> =>
      rig.td.admin.query(
        `INSERT INTO media_objects (store_id, id, kind, content_type, byte_size, width, height, sha256, storage_key, created_at)
         VALUES ($1, gen_random_uuid(), $2, $3, 10, $4, $5, $6, $7, now())`,
        [id, kind, type, w, h, 'cd'.repeat(32), `${id}/${'cd'.repeat(32)}`],
      );
    await expect(bad('image/svg+xml', 'image', 10, 10)).rejects.toThrow(/media_objects_type_check/u);
    await expect(bad('image/png', 'font', null, null)).rejects.toThrow(/media_objects_kind_type_check/u);
    await expect(bad('image/png', 'image', null, null)).rejects.toThrow(/media_objects_dimensions_check/u);
    await expect(bad('font/woff2', 'font', 10, 10)).rejects.toThrow(/media_objects_dimensions_check/u);
    await expect(bad('image/png', 'image', 5000, 10)).rejects.toThrow(/media_objects_dimensions_check/u);
    await expect(
      rig.td.admin.query(
        `INSERT INTO media_objects (store_id, id, kind, content_type, byte_size, width, height, sha256, storage_key, created_at)
         VALUES ($1, gen_random_uuid(), 'image', 'image/png', 10, 1, 1, $2, '../../etc/passwd', now())`,
        [id, 'ef'.repeat(32)],
      ),
    ).rejects.toThrow(/media_objects_key_check/u);
  });

  it('takes the file back when the bytes cannot be written', async () => {
    const broken = await createMediaRig({
      blobs: (inner) => ({ ...inner, put: () => Promise.reject(new Error('disk full')) }),
    });
    try {
      const { id, actor } = await broken.store('disk-full');
      expect(await codeOf(broken.service.upload(actor, id, { bytes: f.png(10, 10), filename: 'a.png' }))).toBe('unavailable:media.storage_unavailable');
      const count = await broken.td.admin.query('SELECT count(*)::int AS n FROM media_objects WHERE store_id = $1', [id]);
      expect(count.rows[0]).toEqual({ n: 0 });
    } finally {
      await broken.close();
    }
  });
});

const only = (...scopes: Scope[]): Scope[] => scopes;
const square = (n: number): Uint8Array => f.png(n, n);

describe('who may', () => {

  it('products writers and themes writers upload; readers and others do not', async () => {
    const s = await rig.store('scoped');
    const as = (scopes: Scope[]) => ({ ...s.actor, scopes: new Set(scopes) });
    await rig.service.upload(as(only('write_products')), s.id, { bytes: square(11), filename: 'a.png' });
    await rig.service.upload(as(only('write_themes')), s.id, { bytes: square(12), filename: 'a.png' });
    for (const scopes of [only('read_products', 'read_themes'), only('write_content', 'write_settings', 'write_orders'), only()]) {
      expect(await codeOf(rig.service.upload(as(scopes), s.id, { bytes: square(13), filename: 'a.png' }))).toBe('forbidden:actor.scope_missing');
    }
    expect(await codeOf(rig.service.upload(undefined, s.id, { bytes: square(13), filename: 'a.png' }))).toBe('unauthenticated:actor.missing');
  });

  it('listing needs read_products and deleting needs write_products (a themes writer cannot delete a product picture)', async () => {
    const s = await rig.store('scoped-2');
    const as = (scopes: Scope[]) => ({ ...s.actor, scopes: new Set(scopes) });
    const { media } = await rig.service.upload(s.actor, s.id, { bytes: f.png(20, 20), filename: 'a.png' });
    expect(await codeOf(rig.service.list(as(only('write_themes')), s.id))).toBe('forbidden:actor.scope_missing');
    expect((await rig.service.list(as(only('read_products')), s.id)).items).toHaveLength(1);
    expect(await codeOf(rig.service.remove(as(only('write_themes', 'read_products')), s.id, media.id))).toBe('forbidden:actor.scope_missing');
    await rig.service.remove(as(only('write_products')), s.id, media.id);
  });
});

describe('list', () => {
  it('lists newest first, in pages that end', async () => {
    const { id, actor } = await rig.store('pager');
    const made: string[] = [];
    for (let n = 1; n <= 5; n += 1) {
      rig.clock.advance(1000);
      made.push((await rig.service.upload(actor, id, { bytes: f.png(n, n), filename: 'a.png' })).media.id);
    }
    const first = await rig.service.list(actor, id, { limit: 2 });
    expect(first.items.map((m) => m.id)).toEqual([made[4], made[3]]);
    const second = await rig.service.list(actor, id, { limit: 2, ...(first.next === undefined ? {} : { after: first.next }) });
    expect(second.items.map((m) => m.id)).toEqual([made[2], made[1]]);
    const third = await rig.service.list(actor, id, { limit: 2, ...(second.next === undefined ? {} : { after: second.next }) });
    expect(third.items.map((m) => m.id)).toEqual([made[0]]);
    expect(third.next).toBeUndefined();
  });

  it('keeps the page size to its ceiling and refuses a cursor that is not an id', async () => {
    const { id, actor } = await rig.store('pager-2');
    expect((await rig.service.list(actor, id, { limit: 100_000 })).items).toEqual([]);
    expect(await codeOf(rig.service.list(actor, id, { after: "x'; drop table media_objects" }))).toBe('invalid:media.cursor_invalid');
  });
});

describe('delete and open', () => {
  it('removes the row and the file, and then the file is not there', async () => {
    const { id, actor } = await rig.store('remover');
    const { media } = await rig.service.upload(actor, id, { bytes: await r.picture('webp', 40, 40), filename: 'a.webp' });
    const stored = await rig.blobs.get(media.storageKey);
    expect(Array.from(await buffer((await rig.service.open(id, media.id))?.stream ?? Readable.from([])))).toEqual(Array.from(stored ?? []));
    await rig.service.remove(actor, id, media.id);
    expect(await rig.service.open(id, media.id)).toBeUndefined();
    expect(await codeOf(rig.service.remove(actor, id, media.id))).toBe('not_found:media.not_found');
    expect(await codeOf(rig.service.remove(actor, id, 'not-an-id'))).toBe('not_found:media.not_found');
    await expect(readFile(join(rig.dir, id, media.sha256))).rejects.toThrow();
  });

  it('opens nothing for a row whose file is gone, or for ids that are not ids', async () => {
    const { id, actor } = await rig.store('lost');
    const { media } = await rig.service.upload(actor, id, { bytes: f.png(8, 8), filename: 'a.png' });
    await rig.blobs.delete(media.storageKey);
    expect(await rig.service.open(id, media.id)).toBeUndefined();
    expect(await rig.service.open('../..', media.id)).toBeUndefined();
    expect(await rig.service.open(id, '../x')).toBeUndefined();
  });

  it('a delete never reaches the same bytes of another store', async () => {
    const a = await rig.store('del-a');
    const b = await rig.store('del-b');
    const bytes = f.png(33, 33);
    const one = await rig.service.upload(a.actor, a.id, { bytes, filename: 'a.png' });
    const two = await rig.service.upload(b.actor, b.id, { bytes, filename: 'a.png' });
    await rig.service.remove(a.actor, a.id, one.media.id);
    expect(await rig.service.open(b.id, two.media.id)).toBeDefined();
  });
});

describe('isolation between stores', () => {
  it('a store cannot see, open, list or delete another store\'s file by any door', async () => {
    const a = await rig.store('iso-a');
    const b = await rig.store('iso-b');
    const { media } = await rig.service.upload(a.actor, a.id, { bytes: f.png(50, 50), filename: 'a.png' });
    // Another store's id with this store's media id: nothing.
    expect(await rig.service.open(b.id, media.id)).toBeUndefined();
    // The actor of b asking about a: the store is not theirs.
    expect(await codeOf(rig.service.list(b.actor, a.id))).toBe('not_found:store.not_found');
    expect(await codeOf(rig.service.remove(b.actor, a.id, media.id))).toBe('not_found:store.not_found');
    expect(await codeOf(rig.service.upload(b.actor, a.id, { bytes: f.png(51, 51), filename: 'a.png' }))).toBe('not_found:store.not_found');
    // Their own store: the id is not theirs, so nothing is there.
    expect(await codeOf(rig.service.remove(b.actor, b.id, media.id))).toBe('not_found:media.not_found');
    expect((await rig.service.list(b.actor, b.id)).items).toEqual([]);
    expect(await rig.service.open(a.id, media.id)).toBeDefined();
  });

  it('row level security answers each store only its own rows, and refuses a row written for another', async () => {
    const a = await rig.store('rls-a');
    const b = await rig.store('rls-b');
    await rig.service.upload(a.actor, a.id, { bytes: f.png(60, 60), filename: 'a.png' });
    const pool = rig.td.rawPool('arabfy_app');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.store_id', $1, true)`, [b.id]);
      expect((await client.query('SELECT 1 FROM media_objects')).rowCount).toBe(0);
      await expect(
        client.query(
          `INSERT INTO media_objects (store_id, id, kind, content_type, byte_size, width, height, sha256, storage_key, created_at)
           VALUES ($1, gen_random_uuid(), 'image', 'image/png', 10, 1, 1, $2, $3, now())`,
          [a.id, 'aa'.repeat(32), `${a.id}/${'aa'.repeat(32)}`],
        ),
      ).rejects.toThrow(/row-level security/u);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.store_id', $1, true)`, [b.id]);
      expect((await client.query('DELETE FROM media_objects')).rowCount).toBe(0);
      await expect(client.query('UPDATE media_objects SET width = 1')).rejects.toThrow(/permission denied/u);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    const left = await rig.td.admin.query('SELECT count(*)::int AS n FROM media_objects WHERE store_id = $1', [a.id]);
    expect(left.rows[0]).toEqual({ n: 1 });
  });
});

describe('the address of a file', () => {
  it('is on the media host: store id and object id, and an extension from the type, nothing the user typed', async () => {
    const { id, actor } = await rig.store('addressed');
    const { media } = await rig.service.upload(actor, id, { bytes: await r.picture('jpeg', 70, 70), filename: 'my holiday <script>.JPG' });
    expect(mediaUrl(URLS, id, media)).toBe(`https://media.stores.test/${id}/${media.id}.jpg`);
  });
});

