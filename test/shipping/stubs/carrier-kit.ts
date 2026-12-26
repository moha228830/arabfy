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

import { oto } from '../../../src/apps/oto/oto.ts';
import type { OtoStub } from './oto-stub.ts';

export const OTO_DELIVERY_OPTION = '5521';

export function otoRuntime(stub: OtoStub, overrides: { secrets?: Record<string, string>; settings?: Record<string, string>; now?: () => Date } = {}): AppRuntime {
  return {
    storeId: STORE,
    appId: 'oto',
    settings: { environment: 'test', delivery_option_id: OTO_DELIVERY_OPTION, pickup_location_code: 'WH-1', ...overrides.settings },
    secrets: { refresh_token: stub.refreshToken, webhook_secret: stub.secretKey, ...overrides.secrets },
    http: stub.http(oto.manifest.hosts, 'oto'),
    now: overrides.now ?? (() => new Date('2030-01-01T00:00:00.000Z')),
    notifyUrl: `https://arabfy.test/v1/apps/${STORE}/oto/notify`,
  };
}

export const saudiParcel = (reference: string, over: Partial<CarrierParcel> = {}): CarrierParcel =>
  parcelOf(reference, { currency: 'SAR', recipient: { name: 'سعد العلي', phone: '+966500000001', city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4', line2: 'حي الورود', notes: '' }, ...over });

import { aramex } from '../../../src/apps/aramex/aramex.ts';
import type { AramexStub } from './aramex-stub.ts';

export function aramexRuntime(stub: AramexStub, overrides: { secrets?: Record<string, string>; settings?: Record<string, string> } = {}): AppRuntime {
  return {
    storeId: STORE,
    appId: 'aramex',
    settings: {
      environment: 'test',
      account_entity: stub.client['AccountEntity'] ?? '',
      account_country_code: stub.client['AccountCountryCode'] ?? '',
      sender_name: 'متجر التجربة',
      sender_phone: '+966500000099',
      sender_city: 'الرياض',
      sender_address: 'شارع العليا، مبنى 12',
      ...overrides.settings,
    },
    secrets: { username: stub.client['UserName'] ?? '', password: stub.client['Password'] ?? '', account_number: stub.client['AccountNumber'] ?? '', account_pin: stub.client['AccountPin'] ?? '', ...overrides.secrets },
    http: stub.http(aramex.manifest.hosts, 'aramex'),
    now: () => new Date('2030-01-01T00:00:00.000Z'),
    notifyUrl: `https://arabfy.test/v1/apps/${STORE}/aramex/notify`,
  };
}
