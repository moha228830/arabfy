// POST /v1/payments/:storeId/:method/notify, asked over HTTP with the real use cases on Postgres: the provider's own
// signature over the raw bytes is the only credential; a notification for another store's hold changes nothing; a bad
// signature is 400 with its message in both languages; and every refusal of the module has words in both languages.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { PAYMENTS_MESSAGES } from '../../src/modules/payments/http/messages.ts';
import { installNotificationBody, paymentsRoutes } from '../../src/modules/payments/http/notify-routes.ts';
import { createFixture, type Fixture } from '../support/http-fixture.ts';
import { captured, closeRig, createPaymentsRig, holdRow, makeVariant, otherShop, startCard, stockOf, type PaymentsRig } from './kit.ts';
import { listFilesRecursive } from '../support/list-files.ts';

const BODY = z.record(z.string(), z.unknown());
let rig: PaymentsRig;
let fx: Fixture;

beforeAll(async () => {
  rig = await createPaymentsRig();
  fx = await createFixture({
    bare: true,
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, ORDERS_MESSAGES, PAYMENTS_MESSAGES)) },
    prepare: installNotificationBody,
    extra: [paymentsRoutes({ payments: rig.payments })],
  });
});
afterAll(async () => {
  await fx.server.close();
  await closeRig(rig);
});

async function post(storeId: string, method: string, body: Uint8Array, headers: Record<string, string>, language?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fx.server.app.inject({
    method: 'POST',
    url: `/v1/payments/${storeId}/${method}/notify`,
    headers: { 'content-type': 'application/json', ...(language === undefined ? {} : { 'accept-language': language }), ...headers },
    payload: Buffer.from(body),
  });
  return { status: response.statusCode, body: response.body === '' ? {} : BODY.parse(JSON.parse(response.body)) };
}

describe('the notification route', () => {
  it('makes the order from a signed capture with no session, and answers a repeat the same way', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const started = await startCard(rig, { variantId });
    const note = rig.provider.notification(captured(started));
    expect(await post(rig.shop.storeId, 'card', note.body, note.headers)).toEqual({ status: 200, body: { received: true } });
    expect(await post(rig.shop.storeId, 'card', note.body, note.headers)).toEqual({ status: 200, body: { received: true } });
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
    expect(await stockOf(rig, variantId)).toBe(2);
  });

  it('hands the provider the bytes as they were sent, whatever the spacing of the JSON', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const started = await startCard(rig, { variantId });
    const text = JSON.stringify(captured(started), null, 4);
    const signed = rig.provider.signText(text);
    expect((await post(rig.shop.storeId, 'card', new TextEncoder().encode(text), signed)).status).toBe(200);
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
  });

  it('asked from another store, changes nothing', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const started = await startCard(rig, { variantId });
    const other = await otherShop(rig);
    const note = rig.provider.notification(captured(started));
    expect((await post(other.storeId, 'card', note.body, note.headers)).status).toBe(200);
    expect((await holdRow(rig, started.orderId)).status).toBe('awaiting');
  });

  it('refuses a bad signature in the language asked, and a method nobody takes', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    const started = await startCard(rig, { variantId });
    const forged = rig.provider.forged(captured(started));
    const ar = await post(rig.shop.storeId, 'card', forged.body, forged.headers, 'ar');
    const en = await post(rig.shop.storeId, 'card', forged.body, forged.headers, 'en');
    expect([ar.status, en.status]).toEqual([400, 400]);
    expect(JSON.stringify(ar.body)).toContain(PAYMENTS_MESSAGES.ar['payments.notification_rejected']);
    expect(JSON.stringify(en.body)).toContain(PAYMENTS_MESSAGES.en['payments.notification_rejected']);
    expect((await holdRow(rig, started.orderId)).status).toBe('awaiting');
    expect((await post(rig.shop.storeId, 'cod', forged.body, forged.headers)).status).toBe(404);
    expect((await post(rig.shop.storeId, 'nonsense', forged.body, forged.headers)).status).toBe(404);
    // A path too long to be any method or store is the same unknown method, never a failure of the server.
    expect((await post(rig.shop.storeId, 'm'.repeat(40), forged.body, forged.headers)).status).toBe(404);
    expect((await post('s'.repeat(80), 'card', forged.body, forged.headers)).status).toBe(404);
  });

  it('is not the way for a body larger than a notification can be', async () => {
    const big = new Uint8Array(70 * 1024).fill(32);
    const response = await post(rig.shop.storeId, 'card', big, {});
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });
});

describe('the words of the module', () => {
  it('has a sentence in both languages for every code the module raises', () => {
    const root = fileURLToPath(new URL('../../src/modules/payments/', import.meta.url));
    const found = new Set<string>();
    return listFilesRecursive(root).then((files) => {
      for (const file of files.filter((f) => f.endsWith('.ts') && !f.includes('messages'))) {
        for (const match of readFileSync(file, 'utf8').matchAll(/AppError\('[a-z_]+',\s*'(payments\.[a-z_]+)'/gu)) found.add(match[1] ?? '');
      }
      const internal = new Set(['payments.hold_unsound', 'payments.hold_vanished', 'payments.start_not_online']);
      for (const code of [...found].filter((c) => !internal.has(c))) {
        expect(PAYMENTS_MESSAGES.ar[code], `ar ${code}`).toBeTruthy();
        expect(PAYMENTS_MESSAGES.en[code], `en ${code}`).toBeTruthy();
      }
      expect(found.size).toBeGreaterThan(5);
    });
  });
});
