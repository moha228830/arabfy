// A carrier app wired to its carrier's stand-in server: the runtime the framework would hand it (settings, keys, the guarded door).
import type { AppRuntime } from '../../../src/modules/apps/index.ts';
import type { CarrierParcel } from '../../../src/modules/orders/index.ts';
import type { BostaStub } from './bosta-stub.ts';
import { bosta } from '../../../src/apps/bosta/bosta.ts';

export const STORE = '11111111-1111-4111-8111-111111111111';
export const BOSTA_SECRET = 'bosta-hook-secret-0123456789';

export function bostaRuntime(stub: BostaStub, overrides: { secrets?: Record<string, string>; settings?: Record<string, string> } = {}): AppRuntime {
  return {
    storeId: STORE,
    appId: 'bosta',
    settings: { environment: 'test', business_location_id: 'loc-0001', ...overrides.settings },
    secrets: { api_key: stub.apiKey, webhook_secret: BOSTA_SECRET, ...overrides.secrets },
    http: stub.http(bosta.manifest.hosts, 'bosta'),
    now: () => new Date('2030-01-01T00:00:00.000Z'),
    notifyUrl: `https://arabfy.test/v1/apps/${STORE}/bosta/notify`,
  };
}

export const parcelOf = (reference: string, over: Partial<CarrierParcel> = {}): CarrierParcel => ({
  storeId: STORE,
  reference,
  orderNumber: 1001,
  recipient: { name: 'سعد العلي', phone: '+201000000001', city: 'Cairo', line1: 'شارع التحرير، مبنى 4', line2: 'الدقي', notes: '' },
  items: [{ title: 'قميص', quantity: 2 }],
  cashMinor: 12550n,
  currency: 'EGP',
  weightGrams: 800,
  ...over,
});
