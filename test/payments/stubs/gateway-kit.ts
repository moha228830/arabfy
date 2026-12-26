// A payment app wired to its provider's stand-in server: the runtime the framework would hand it (settings, keys, the guarded door).
import type { AppRuntime } from '../../../src/modules/apps/index.ts';
import { moyasar } from '../../../src/apps/moyasar/moyasar.ts';
import { myfatoorah } from '../../../src/apps/myfatoorah/myfatoorah.ts';
import { paymob } from '../../../src/apps/paymob/paymob.ts';
import { moyasarStub, type MoyasarStub } from './moyasar-stub.ts';
import { myfatoorahStub, type MyFatoorahStub } from './myfatoorah-stub.ts';
import { paymobStub, type PaymobStub } from './paymob-stub.ts';

export const STORE = '11111111-1111-4111-8111-111111111111';
export const NOTIFY = `https://arabfy.test/v1/apps/${STORE}/moyasar/notify`;

export function moyasarRuntime(stub: MoyasarStub, overrides: { secrets?: Record<string, string> } = {}): AppRuntime {
  return {
    storeId: STORE,
    appId: 'moyasar',
    settings: {},
    secrets: { secret_key: stub.secretKey, webhook_secret: 'whsec-test-token-0001', ...overrides.secrets },
    http: stub.http(moyasar.manifest.hosts, 'moyasar'),
    now: () => new Date(),
    notifyUrl: NOTIFY,
  };
}

export function paymobRuntime(stub: PaymobStub, overrides: { secrets?: Record<string, string>; settings?: Record<string, string> } = {}): AppRuntime {
  return {
    storeId: STORE,
    appId: 'paymob',
    settings: { public_key: 'egy_pk_test_0123456789abcdef', card_integration_id: '4000001', wallet_integration_id: '', ...overrides.settings },
    secrets: { secret_key: stub.secretKey, hmac_secret: stub.hmacSecret, ...overrides.secrets },
    http: stub.http(paymob.manifest.hosts, 'paymob'),
    now: () => new Date(),
    notifyUrl: `https://arabfy.test/v1/apps/${STORE}/paymob/notify`,
  };
}

export function myfatoorahRuntime(stub: MyFatoorahStub, overrides: { secrets?: Record<string, string>; settings?: Record<string, string> } = {}): AppRuntime {
  return {
    storeId: STORE,
    appId: 'myfatoorah',
    settings: { environment: 'test', region: 'kw', ...overrides.settings },
    secrets: { api_token: stub.token, webhook_secret: stub.webhookSecret, ...overrides.secrets },
    http: stub.http(myfatoorah.manifest.hosts, 'myfatoorah'),
    now: () => new Date(),
    notifyUrl: `https://arabfy.test/v1/apps/${STORE}/myfatoorah/notify`,
  };
}

export { moyasar, paymob, myfatoorah, moyasarStub, paymobStub, myfatoorahStub };
