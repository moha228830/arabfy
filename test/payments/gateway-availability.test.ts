// PAY-14 (spec 18.4, builds on PAY-8): in a real program a store has the card method only through a gateway that is installed AND
// enabled with keys. Before that, while it is only installed or configured, while it is paused, and after it is removed, the card is
// hidden from shoppers, cannot be switched on by the merchant, and cannot be paid. One store's gateway is no one else's.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { refusal, closeRig, createAppsRig, makeVariant, MOYASAR_FIELDS, MYFATOORAH_FIELDS, startInput, type AppsRig } from '../apps/kit.ts';
import { startPages, type Pages } from '../checkout-pages/kit.ts';

describe('PAY-14: what a shopper and a merchant see of the card method', () => {
  let kit: Pages;
  beforeAll(async () => {
    kit = await startPages();
  });
  afterAll(async () => {
    await kit.close();
  });

  const setInstall = async (storeId: string, state: string | undefined): Promise<void> => {
    await kit.rig.catalog.stores.td.admin.query('DELETE FROM app_installs WHERE store_id = $1', [storeId]);
    if (state === undefined) return;
    await kit.rig.catalog.stores.td.admin.query(
      "INSERT INTO app_installs (store_id, app_id, id, kind, method, state, settings, secret_hints, version, installed_at, updated_at) VALUES ($1, 'moyasar', $2, 'payment', 'card', $3, '{}', '{}', 1, now(), now())",
      [storeId, randomUUID(), state],
    );
  };
  const offered = async (shop: Awaited<ReturnType<Pages['shop']>>): Promise<readonly string[]> => {
    const path = await kit.checkout(shop, await kit.cart(shop, 1));
    return (await kit.pages.open(path.split('/').pop() ?? '')).methods;
  };
  const enableCard = (shop: Awaited<ReturnType<Pages['shop']>>): Promise<unknown> =>
    kit.rig.service.savePaymentMethods(shop.owner, { methods: [{ method: 'card', enabled: true, minTotalMinor: null, maxTotalMinor: null, feeMinor: '0' }] });

  it('hides it, and refuses to switch it on, until the gateway is enabled; and hides it again when paused or removed', async () => {
    const shop = await kit.shop();
    const other = await kit.shop();
    expect(await offered(shop)).toEqual(['cod']);
    expect(await refusal(enableCard(shop))).toBe('checkout.method_needs_gateway');
    expect((await kit.rig.service.listPaymentMethods(shop.owner)).methods.find((m) => m.method === 'card')).toMatchObject({ needsGateway: true });
    for (const state of ['installed', 'configured']) {
      await setInstall(shop.storeId, state);
      expect(await refusal(enableCard(shop)), state).toBe('checkout.method_needs_gateway');
      expect(await offered(shop), state).toEqual(['cod']);
    }
    await setInstall(shop.storeId, 'enabled');
    expect(await refusal(enableCard(shop))).toBe('no refusal');
    expect(await offered(shop)).toEqual(['cod', 'card']);
    expect((await kit.rig.service.listPaymentMethods(shop.owner)).methods.find((m) => m.method === 'card')).toMatchObject({ needsGateway: false, enabled: true });
    // The gateway is this store's own.
    expect(await offered(other)).toEqual(['cod']);
    await setInstall(shop.storeId, 'paused');
    expect(await offered(shop)).toEqual(['cod']);
    await setInstall(shop.storeId, 'removed');
    expect(await offered(shop)).toEqual(['cod']);
  });
});

describe('PAY-14: what a payment can do', () => {
  let rig: AppsRig;
  beforeAll(async () => {
    rig = await createAppsRig({ production: true });
  });
  afterAll(async () => {
    await closeRig(rig);
  });

  it('cannot start a card payment without an enabled gateway, whatever the state of the install', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const start = (): Promise<unknown> => rig.payments.startPayment(startInput(rig, { variantId }));
    expect(await refusal(start())).toBe('payments.method_unavailable');
    await rig.composition.apps.install(rig.merchant, 'moyasar');
    expect(await refusal(start())).toBe('payments.method_unavailable');
    await rig.composition.apps.configure(rig.merchant, 'moyasar', MOYASAR_FIELDS);
    expect(await refusal(start())).toBe('payments.method_unavailable');
    await rig.composition.apps.enable(rig.merchant, 'moyasar');
    expect(await refusal(start())).toBe('no refusal');
    await rig.composition.apps.pause(rig.merchant, 'moyasar');
    expect(await refusal(start())).toBe('payments.method_unavailable');
    // Nothing was taken from the stock by the refused tries: only the one that went through holds it.
    const held = await rig.admin.query("SELECT count(*)::int AS n FROM payment_holds WHERE store_id = $1 AND status = 'awaiting'", [rig.shop.storeId]);
    expect(held.rows[0]?.n).toBe(1);
  });
});

describe('PAY-17: MyFatoorah is offered by the country of the store', () => {
  let rig: AppsRig;
  beforeAll(async () => {
    rig = await createAppsRig({ production: true });
  });
  afterAll(async () => {
    await closeRig(rig);
  });

  const setCurrency = (currency: string): Promise<unknown> => rig.admin.query('UPDATE store_profile SET currency = $2 WHERE store_id = $1', [rig.shop.storeId, currency]);
  const listed = async (): Promise<string[]> => (await rig.composition.apps.list(rig.merchant)).apps.map((a) => a.id);

  it('lists it for a store of a country it serves, and neither lists it nor lets it be installed for a store of another country', async () => {
    for (const currency of ['KWD', 'SAR', 'AED', 'QAR', 'BHD', 'OMR', 'EGP']) {
      await setCurrency(currency);
      expect(await listed(), currency).toContain('myfatoorah');
    }
    await setCurrency('USD');
    expect(await listed()).not.toContain('myfatoorah');
    expect(await refusal(rig.composition.apps.install(rig.merchant, 'myfatoorah'))).toBe('apps.country_not_served');
    await setCurrency('SAR');
  });

  it('does not let the card be paid through it until it is installed, set up and enabled', async () => {
    await setCurrency('KWD');
    await rig.admin.query('UPDATE stores SET currency = $2 WHERE id = $1', [rig.shop.storeId, 'KWD']);
    const variantId = await makeVariant(rig, { stock: 5 });
    const start = (): Promise<unknown> => rig.payments.startPayment(startInput(rig, { variantId, phone: '55123456' }));
    expect(await refusal(start())).toBe('payments.method_unavailable');
    await rig.composition.apps.install(rig.merchant, 'myfatoorah');
    expect(await refusal(start())).toBe('payments.method_unavailable');
    await rig.composition.apps.configure(rig.merchant, 'myfatoorah', MYFATOORAH_FIELDS);
    expect(await refusal(start())).toBe('payments.method_unavailable');
    await rig.composition.apps.enable(rig.merchant, 'myfatoorah');
    expect(await refusal(start())).toBe('no refusal');
    await rig.composition.apps.pause(rig.merchant, 'myfatoorah');
    expect(await refusal(start())).toBe('payments.method_unavailable');
  });
});
