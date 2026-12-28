// COD-8 (spec 18.16): the pixel, confirmation and WhatsApp set-up routes of the real program ask for the marketing scopes,
// and another store's id is a 404.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootPixels, merchantOf, type Program, type Shop } from '../pixels/program.ts';

let program: Program;
let shop: Shop;
let other: Shop;
let call: Awaited<ReturnType<typeof merchantOf>>;

const ORDER = '99999999-9999-4999-8999-999999999999';
const SETTINGS = { mode: 'all', riskThreshold: 60, autoConfirm: true, autoCancel: false, noReplyHours: 24 };
const ROUTES: readonly (readonly [string, string, unknown])[] = [
  ['GET', '/marketing/pixels', undefined],
  ['PUT', '/marketing/pixels', { cookieBanner: true }],
  ['GET', '/marketing/confirmation-settings', undefined],
  ['PUT', '/marketing/confirmation-settings', SETTINGS],
  ['GET', '/marketing/confirmations', undefined],
  ['GET', `/marketing/confirmations/${ORDER}`, undefined],
  ['POST', `/marketing/confirmations/${ORDER}/resend`, undefined],
  ['GET', '/marketing/whatsapp', undefined],
];

beforeAll(async () => {
  ({ program } = await bootPixels());
  shop = await program.shop();
  other = await program.shop();
  call = await merchantOf(program, shop);
}, 120_000);
afterAll(async () => {
  await program.stop();
});

describe('COD-8: the marketing routes', () => {
  it('answer the merchant of the store', async () => {
    expect((await call('PUT', '/marketing/confirmation-settings', SETTINGS)).status).toBe(200);
    expect(JSON.parse((await call('GET', '/marketing/confirmation-settings')).body)).toEqual(SETTINGS);
    expect(JSON.parse((await call('GET', '/marketing/confirmations')).body)).toEqual({ items: [], nextCursor: null });
    expect((await call('GET', `/marketing/confirmations/${ORDER}`)).status).toBe(404);
    expect(JSON.parse((await call('GET', '/marketing/whatsapp')).body)).toMatchObject({ installed: false, verifyToken: null });
    expect((await call('PUT', '/marketing/confirmation-settings', { ...SETTINGS, noReplyHours: 0 })).status).toBeGreaterThanOrEqual(400);
  });

  it('are a 404 for another store’s id and refuse a caller with no session', async () => {
    const session = await program.services.identity.login({ email: shop.email, password: 'correct horse battery', ip: '10.9.9.8' });
    for (const [method, path, body] of ROUTES) {
      const ask = (storeId: string, headers: Record<string, string>) =>
        program.send({ storefront: false, host: program.domains.platform, method, path: `/v1/stores/${storeId}${path}`, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      expect((await ask(other.storeId, { authorization: `Bearer ${session.sessionToken}` })).status, `${method} ${path}`).toBe(404);
      expect((await ask(shop.storeId, {})).status, `${method} ${path}`).toBe(401);
    }
  });
});
