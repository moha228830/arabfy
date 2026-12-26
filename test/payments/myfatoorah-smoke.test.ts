// PAY-25 (spec 18.4): the live check of MyFatoorah (tools/gateways/smoke.ts) talks to MyFatoorah's documented test host and to no
// other, takes its token from the environment, and never carries it into a message. The check itself is not run by any test: it
// calls a real provider. What is proven here is the guard around it, on the stand-in.
import { describe, expect, it } from 'vitest';
import { createProviderCalls } from '../../src/kernel/providers/provider-calls.ts';
import { myfatoorah, myfatoorahStub } from './stubs/gateway-kit.ts';
import { MYFATOORAH_SMOKE_HOSTS, MYFATOORAH_TOKEN_VARIABLE, myfatoorahSmokeConfig, myfatoorahSmokeHttp } from '../../tools/gateways/myfatoorah-smoke.ts';
import { MYFATOORAH_TEST_HOST } from '../../src/apps/myfatoorah/myfatoorah.ts';

const REQUEST = { storeId: '11111111-1111-4111-8111-111111111111', orderId: '22222222-2222-4222-8222-222222222222', amountMinor: 1_000n, currency: 'KWD', returnUrl: 'https://example.invalid/back', idempotencyKey: 'k1' } as const;

function smokeRuntime(settings: Record<string, string>) {
  const stub = myfatoorahStub();
  const http = myfatoorahSmokeHttp({ fetch: stub.fetch, calls: createProviderCalls() });
  const config = myfatoorahSmokeConfig({ [MYFATOORAH_TOKEN_VARIABLE]: stub.token });
  return { stub, runtime: { storeId: REQUEST.storeId, appId: 'myfatoorah', http, now: () => new Date(), notifyUrl: 'https://example.invalid/notify', settings: { ...config.settings, ...settings }, secrets: config.secrets } };
}

describe('PAY-25: the live check of MyFatoorah', () => {
  it('may call the documented test host and no other', () => {
    expect(MYFATOORAH_SMOKE_HOSTS).toEqual(['apitest.myfatoorah.com']);
    expect(MYFATOORAH_TEST_HOST).toBe('apitest.myfatoorah.com');
  });

  it('works on the test host', async () => {
    const { stub, runtime } = smokeRuntime({});
    const started = await myfatoorah.create(runtime).start(REQUEST);
    expect(started.kind).toBe('redirect');
    expect(stub.requests.map((r) => r.host)).toEqual(['apitest.myfatoorah.com']);
  });

  it.each(['kw', 'sa', 'ae', 'qa', 'eg'])('refuses every live host even when the settings say live (region %s), and sends nothing', async (region) => {
    const { stub, runtime } = smokeRuntime({ environment: 'live', region });
    const currency = { kw: 'KWD', sa: 'SAR', ae: 'AED', qa: 'QAR', eg: 'EGP' }[region] ?? 'KWD';
    await expect(myfatoorah.create(runtime).start({ ...REQUEST, currency })).rejects.toThrow();
    expect(await myfatoorah.verify(runtime)).toEqual({ ok: false, reason: 'unreachable' });
    expect(stub.requests).toEqual([]);
  });

  it('asks for its token in the environment, says which variable when it is missing, and never puts the token in a message', async () => {
    expect(() => myfatoorahSmokeConfig({})).toThrow(MYFATOORAH_TOKEN_VARIABLE);
    expect(() => myfatoorahSmokeConfig({ [MYFATOORAH_TOKEN_VARIABLE]: '' })).toThrow(MYFATOORAH_TOKEN_VARIABLE);
    expect(MYFATOORAH_TOKEN_VARIABLE).toBe('MYFATOORAH_TEST_TOKEN');
    const { stub, runtime } = smokeRuntime({});
    stub.failNext(1);
    const failure = await myfatoorah.create(runtime).start(REQUEST).then(() => undefined, (e: unknown) => e);
    expect(failure instanceof Error ? failure.message : '').not.toContain(stub.token);
  });
});
