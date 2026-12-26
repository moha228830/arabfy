// The shipping rig with the carrier apps composed on it exactly as main.ts composes them: the real orders module, the real apps
// framework and the three carrier apps, with the carriers' servers replaced by in-memory stand-ins (spec 18.7.1).
import { createCheckoutHold } from '../../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../../src/modules/checkout/infra/postgres-checkout.ts';
import { createOrdersService, type OrdersService } from '../../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../../src/modules/orders/infra/postgres-orders.ts';
import { composeApps, type AppsComposition } from '../../../src/compose/apps.ts';
import type { GuardedFetch } from '../../../src/kernel/http/fetch-guard.ts';
import { createProviderCalls } from '../../../src/kernel/providers/provider-calls.ts';
import { ringOf } from '../../apps/kit.ts';
import { createShippingRig, type ShippingRig } from '../kit.ts';
import { ARAMEX_HOSTS, aramexStub, type AramexStub } from './aramex-stub.ts';
import { BOSTA_HOSTS, bostaStub, type BostaStub } from './bosta-stub.ts';
import { OTO_HOSTS, otoStub, type OtoStub } from './oto-stub.ts';

export interface CarrierRig extends ShippingRig {
  readonly composition: AppsComposition;
  /** The orders service with the carriers the stores installed behind it. */
  readonly carrierOrders: OrdersService;
  readonly bosta: BostaStub;
  readonly oto: OtoStub;
  readonly aramex: AramexStub;
  /** Install, set up and enable a carrier app for the shop. */
  enableOto(): Promise<void>;
}

export const OTO_FIELDS = (stub: OtoStub): Record<string, string> => ({ refresh_token: stub.refreshToken, webhook_secret: stub.secretKey, environment: 'test', delivery_option_id: '5521', pickup_location_code: 'WH-1' });

export async function createCarrierRig(): Promise<CarrierRig> {
  const t = await createShippingRig();
  const now = (): Date => t.rig.clock.now();
  const bosta = bostaStub('bosta-key-for-the-stub-only', now);
  const oto = otoStub(undefined, undefined, now);
  const aramex = aramexStub();
  const fetch: GuardedFetch = (url, options) => {
    const host = new URL(url).hostname;
    if (BOSTA_HOSTS.includes(host)) return bosta.fetch(url, options);
    if (OTO_HOSTS.includes(host)) return oto.fetch(url, options);
    if (ARAMEX_HOSTS.includes(host)) return aramex.fetch(url, options);
    return Promise.reject(new Error(`no stand-in for ${host}`));
  };
  const td = t.rig.catalog.stores.td;
  const composition = composeApps({
    db: td.db,
    clock: t.rig.clock,
    urls: { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' },
    providers: createProviderCalls(),
    keyring: ringOf('k1'),
    fetch,
  });
  const carrierOrders = createOrdersService({
    repository: createPostgresOrders(td.db, createCheckoutHold({ data: postgresHoldData, clock: t.rig.clock }), t.rig.clock),
    clock: t.rig.clock,
    carriers: composition.carriers,
  });
  composition.bindOrders(carrierOrders);
  return Object.assign(t, {
    composition,
    carrierOrders,
    bosta,
    oto,
    aramex,
    async enableOto() {
      await composition.apps.install(t.staff, 'oto');
      await composition.apps.configure(t.staff, 'oto', OTO_FIELDS(oto));
      await composition.apps.enable(t.staff, 'oto');
    },
  });
}
