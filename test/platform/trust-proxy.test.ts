// TRUST_PROXY: behind a reverse proxy every request comes from the proxy's
// address, so the attempt limits (which count by `request.ip`) would share one
// budget among all clients. The setting names the proxies, and only requests
// that arrive FROM one of them may say who the client is. Off by default, and
// never "trust everything", which would let any client pick its own address.
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { parseTrustProxy } from '../../src/kernel/http/trust-proxy.ts';
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { createFixture, type Fixture } from '../support/http-fixture.ts';

const PROXY = '10.0.0.9';
const CLIENT = '203.0.113.7';

const open: Fixture[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()?.server.close();
});

const whoAmI: RoutePlugin = (routes) => {
  routes.get('/v1/whoami', { kind: 'public' }, (call) => ({ ip: call.request.ip }));
};

async function ipSeenBy(trustProxy: readonly string[] | undefined, remoteAddress: string, forwardedFor?: string): Promise<string> {
  const fx = await createFixture({ bare: true, extra: [whoAmI], server: trustProxy === undefined ? {} : { trustProxy } });
  open.push(fx);
  const response = await fx.server.app.inject({
    method: 'GET',
    url: '/v1/whoami',
    remoteAddress,
    ...(forwardedFor === undefined ? {} : { headers: { 'x-forwarded-for': forwardedFor } }),
  });
  return response.json<{ ip: string }>().ip;
}

describe('TRUST_PROXY reaches request.ip', () => {
  it('off: X-Forwarded-For is ignored, the client is the connection', async () => {
    expect(await ipSeenBy(undefined, PROXY, CLIENT)).toBe(PROXY);
  });

  it('on, for the proxy that connected: the forwarded address is the client', async () => {
    expect(await ipSeenBy([PROXY], PROXY, CLIENT)).toBe(CLIENT);
  });

  it('on, with a network: any proxy inside it is believed', async () => {
    expect(await ipSeenBy(['10.0.0.0/24'], PROXY, CLIENT)).toBe(CLIENT);
  });

  it('on, but the connection is not one of the proxies: the header is a client lying, and is ignored', async () => {
    expect(await ipSeenBy([PROXY], '198.51.100.1', CLIENT)).toBe('198.51.100.1');
  });

  it('a client cannot pick its own address by prefixing the header: the nearest untrusted hop wins', async () => {
    expect(await ipSeenBy([PROXY], PROXY, `1.2.3.4, ${CLIENT}`)).toBe(CLIENT);
  });
});

describe('parseTrustProxy', () => {
  it('is off when unset, empty or "off"', () => {
    for (const raw of [undefined, '', '  ', 'off', 'OFF']) expect(parseTrustProxy(raw)).toBeUndefined();
  });

  it('takes a comma-separated list of addresses and CIDRs, v4 and v6', () => {
    expect(parseTrustProxy(' 10.0.0.9 , 172.16.0.0/12,::1, fd00::/8 ')).toEqual(['10.0.0.9', '172.16.0.0/12', '::1', 'fd00::/8']);
  });

  it.each([
    'true',
    '1',
    '*',
    'loopback',
    'proxy.example.com',
    '10.0.0.9,',
    '10.0.0.9/33',
    '10.0.0.9/-1',
    '10.0.0.9/x',
    '::1/129',
    '300.1.1.1',
    '0.0.0.0/0',
    '::/0',
    '10.0.0.0/0',
  ])('refuses %j: a name, a typo, or trust in everyone', (raw) => {
    expect(() => parseTrustProxy(raw)).toThrow(/TRUST_PROXY/u);
  });
});

describe('loadConfig', () => {
  it('has no trusted proxy by default', () => {
    expect(loadConfig({}).trustProxy).toBeUndefined();
  });

  it('carries the list', () => {
    expect(loadConfig({ TRUST_PROXY: '10.0.0.9,10.1.0.0/16' }).trustProxy).toEqual(['10.0.0.9', '10.1.0.0/16']);
  });

  it('a bad value stops the program at start', () => {
    expect(() => loadConfig({ TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/u);
  });
});
