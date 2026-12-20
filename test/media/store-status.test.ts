// SEC-11 for the files: a store's pictures are served on the media host only as
// long as its pages are. A suspended, closed or deleted store's files answer the
// same plain 404 as a file that never was; a store waiting for approval keeps
// them, because its pages are shown (with noindex) and a page without its
// pictures is a broken page.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STORE_STATUSES } from '../../src/modules/stores/domain/lifecycle.ts';
import * as f from './images.ts';
import { createMediaHttp, type MediaHttp } from './http-kit.ts';
import { z } from 'zod';

let h: MediaHttp;
let storeId: string;
let token: string;
let path: string;
const MEDIA = 'media.stores.test';
const VIEW = z.object({ url: z.string() });

beforeAll(async () => {
  h = await createMediaHttp();
  ({ storeId, token } = await h.member('status-shop'));
  const reply = await h.call('POST', `/v1/stores/${storeId}/media`, {
    token,
    body: f.png(60, 40),
    headers: { 'content-type': 'application/octet-stream', 'x-filename': 's.png' },
  });
  path = new URL(VIEW.parse(reply.json()).url).pathname;
});
afterAll(async () => {
  await h.close();
});

/** Moves the store to `status` the way a superuser repairing a row would; the columns the life cycle table asks for come with it. */
async function force(status: string): Promise<void> {
  await h.rig.td.admin.query(
    `UPDATE stores SET status = $2,
       closed_at = CASE WHEN $2 IN ('closed', 'deleted') THEN now() END,
       closed_from = CASE WHEN $2 = 'closed' THEN 'active' END,
       suspended_at = CASE WHEN $2 = 'suspended' THEN now() END,
       deleted_at = CASE WHEN $2 = 'deleted' THEN now() END
     WHERE id = $1`,
    [storeId, status],
  );
}

const SERVED: Readonly<Record<string, boolean>> = { active: true, pending_review: true };

describe('SEC-11: media follows the store', () => {
  for (const status of STORE_STATUSES) {
    const served = SERVED[status] === true;
    it(`a ${status} store's file ${served ? 'is served' : 'answers 404, with the headers of any other 404'}`, async () => {
      await force('pending_review');
      await force(status);
      const reply = await h.host(MEDIA, path);
      expect(reply.status).toBe(served ? 200 : 404);
      if (!served) {
        expect(reply.headers['cache-control']).toBe('no-store');
        expect(reply.headers['x-content-type-options']).toBe('nosniff');
        expect(String(reply.headers['content-security-policy'])).toContain('sandbox');
        expect(reply.headers['etag']).toBeUndefined();
        expect(reply.headers['set-cookie']).toBeUndefined();
        expect(reply.body.toString()).toBe('Not found');
      }
    });
  }

  it('a store that is reopened serves its files again, and a HEAD or a conditional request is refused the same way while it is hidden', async () => {
    await force('active');
    const first = await h.host(MEDIA, path);
    expect(first.status).toBe(200);
    const etag = String(first.headers['etag']);
    await force('suspended');
    expect((await h.host(MEDIA, path)).status).toBe(404);
    expect((await h.host(MEDIA, path, { method: 'HEAD' })).status).toBe(404);
    // A browser that kept the file asks again: the answer is 404, never 304 for a hidden store.
    expect((await h.host(MEDIA, path, { headers: { 'if-none-match': etag } })).status).toBe(404);
    await force('active');
    expect((await h.host(MEDIA, path)).status).toBe(200);
  });

  it('does not tell a hidden store from one that never was', async () => {
    await force('suspended');
    const hidden = await h.host(MEDIA, path);
    const unknown = await h.host(MEDIA, path.replace(storeId, '00000000-0000-4000-8000-000000000000'));
    expect(hidden.status).toBe(unknown.status);
    expect(hidden.body.toString()).toBe(unknown.body.toString());
    expect(Object.keys(hidden.headers).toSorted()).toEqual(Object.keys(unknown.headers).toSorted());
    await force('active');
  });

  it('answers 503, and not a file, when the status cannot be read', async () => {
    const failing = await createMediaHttp({ storeStatus: () => Promise.reject(new Error('the database is gone')) });
    try {
      const { storeId: id, token: t } = await failing.member('gone-shop');
      const up = await failing.call('POST', `/v1/stores/${id}/media`, { token: t, body: f.png(30, 30), headers: { 'content-type': 'application/octet-stream', 'x-filename': 'g.png' } });
      const where = new URL(VIEW.parse(up.json()).url).pathname;
      const reply = await failing.host(MEDIA, where);
      expect(reply.status).toBe(503);
      expect(reply.headers['retry-after']).toBe('5');
    } finally {
      await failing.close();
    }
  });
});
