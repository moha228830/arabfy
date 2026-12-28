// The activity log names an API key's lines by the key's name (spec 18.12, 18.13), from the store's own keys only: what
// compose/staff.ts hands the activity service for actor kind `api_key`.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresKeyNames } from '../../src/modules/developers/infra/postgres-keys.ts';
import { createDevKit, type DevKit } from './kit.ts';

let kit: DevKit;
beforeAll(async () => {
  kit = await createDevKit();
});
afterAll(async () => {
  await kit.close();
});

describe('the names of a store’s API keys', () => {
  it('are read for the store’s own keys, a revoked key included, and never for another store’s', async () => {
    const shop = await kit.shop();
    const other = await kit.shop();
    const names = createPostgresKeyNames(kit.http.h.td.db);
    const kept = await kit.key(shop, ['read_orders'], { name: 'Warehouse' });
    const gone = await kit.key(shop, ['read_orders'], { name: 'Old till' });
    await kit.call({ method: 'POST', url: `${shop.base}/api-keys/${gone.id}/revoke`, token: shop.merchant.owner.sessionToken });
    const theirs = await kit.key(other, ['read_orders'], { name: 'Theirs' });
    const read = await names(shop.merchant.storeId, [kept.id, gone.id, theirs.id, randomUUID(), 'not-an-id']);
    expect(Object.fromEntries(read)).toEqual({ [kept.id]: 'Warehouse', [gone.id]: 'Old till' });
  });
});
