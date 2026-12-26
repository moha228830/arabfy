// APP-8 (spec 18.4): the only way an app reaches the outside is the door the framework hands it for its own manifest: https only,
// the hosts of the manifest only (compared whole), no address with a password in it, a deadline, a breaker per app, never inside
// a database transaction, and what a failure says never carries an address, a header or a body.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { stubServer, type StubServer } from '../payments/stubs/stub-http.ts';
import { createGuardedFetch, type HopResponse, type Transport } from '../../src/kernel/http/fetch-guard.ts';
import { MAX_APP_CALL_MS, createAppHttp } from '../../src/kernel/providers/app-http.ts';
import { createProviderCalls } from '../../src/kernel/providers/provider-calls.ts';

const HOSTS = ['api.example-pay.test'] as const;
let server: StubServer;
let td: TestDatabase;
let storeId: string;

beforeAll(async () => {
  server = stubServer(() => ({ status: 200, json: { ok: true } }));
  td = await createTestDatabase();
  storeId = await insertStore(td, 'outbound');
});
afterAll(async () => {
  await td.drop();
});

async function codeOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    return isAppError(error) ? error.code : error instanceof Error ? error.name : 'unknown';
  }
  return 'no refusal';
}

// A server that answers after 150 ms. The door's own deadline is 50 ms here, so an ordinary call gives up first.
const slowServer: Transport = () =>
  new Promise((resolve) => {
    setTimeout(() => {
      const bytes = new TextEncoder().encode('{"ok":true}');
      async function* body(): AsyncGenerator<Uint8Array> {
        await Promise.resolve();
        yield bytes;
      }
      const answer: HopResponse = { status: 200, headers: { 'content-type': 'application/json', 'content-length': String(bytes.byteLength) }, body: body(), close: () => undefined };
      resolve(answer);
    }, 150);
  });

describe('APP-8: the door out of an app', () => {
  it('reaches a host of its manifest over https and reads the JSON answer', async () => {
    const http = server.http(HOSTS, 'one');
    const answer = await http.request({ method: 'POST', url: 'https://api.example-pay.test/v1/things', headers: { authorization: 'Bearer x' }, json: { a: 1 } });
    expect(answer).toEqual({ status: 200, ok: true, json: { ok: true } });
    expect(server.requests.at(-1)).toMatchObject({ method: 'POST', host: 'api.example-pay.test', path: '/v1/things', json: { a: 1 } });
  });

  it.each([
    ['plain http', 'http://api.example-pay.test/v1'],
    ['another host', 'https://evil.test/v1'],
    ['a host that only starts with the name', 'https://api.example-pay.test.evil.test/v1'],
    ['a name hidden in the path', 'https://evil.test/api.example-pay.test'],
    ['an address with a password', 'https://user:pass@api.example-pay.test/v1'],
    ['an address that is not one', 'not a url'],
  ])('refuses %s, and sends nothing', async (_name, url) => {
    const before = server.requests.length;
    expect(await codeOf(server.http(HOSTS, 'two').request({ method: 'GET', url }))).toBe('apps.outbound_refused');
    expect(server.requests.length).toBe(before);
  });

  it('refuses to be used inside a database transaction', async () => {
    const http = server.http(HOSTS, 'three');
    const before = server.requests.length;
    const outcome = await codeOf(td.db.withStore(storeId, () => http.request({ method: 'GET', url: 'https://api.example-pay.test/v1' })));
    expect(outcome).not.toBe('no refusal');
    expect(server.requests.length).toBe(before);
  });

  it('opens a breaker for the app after repeated server failures, and answers at once while it is open', async () => {
    const failing = stubServer(() => ({ status: 503, json: { error: 'down' } }));
    const http = failing.http(HOSTS, 'four');
    for (let i = 0; i < 5; i += 1) await codeOf(http.request({ method: 'GET', url: 'https://api.example-pay.test/v1' }));
    const seen = failing.requests.length;
    expect(await codeOf(http.request({ method: 'GET', url: 'https://api.example-pay.test/v1' }))).not.toBe('no refusal');
    expect(failing.requests.length).toBe(seen);
    // Another app's door is its own: one app's trouble does not close another's.
    const other = failing.http(HOSTS, 'five');
    expect(await codeOf(other.request({ method: 'GET', url: 'https://api.example-pay.test/v1' }))).toBe('no refusal');
  });

  it('gives the status and the JSON of an error answer, and a failure to connect names no address, header or body', async () => {
    const refusing = stubServer(() => ({ status: 401, json: { message: 'bad key' } }));
    const answer = await refusing.http(HOSTS, 'six').request({ method: 'GET', url: 'https://api.example-pay.test/v1' });
    expect(answer).toMatchObject({ status: 401, ok: false, json: { message: 'bad key' } });
    const down = stubServer(() => ({ status: 200 }));
    down.failNext(1);
    let message = '';
    try {
      await down.http(HOSTS, 'seven').request({ method: 'POST', url: 'https://api.example-pay.test/v1/secret-path', headers: { authorization: 'Bearer sk_test_ShouldNeverShow1234' }, json: { key: 'sk_test_ShouldNeverShow1234' } });
    } catch (error) {
      message = `${error instanceof Error ? error.message : ''} ${JSON.stringify(error)}`;
    }
    expect(message).not.toBe('');
    for (const word of ['sk_test_ShouldNeverShow1234', 'secret-path', 'api.example-pay.test', 'authorization']) expect(message).not.toContain(word);
  });

  it('waits longer for one call that asks for it (a gateway refund), up to a ceiling, and the others keep the short deadline', async () => {
    // The door's own deadline is 50 ms here, and the server answers after 150 ms, so an ordinary call gives up first.
    const fetch = createGuardedFetch({ resolve: () => Promise.resolve(['198.51.100.7']), transport: slowServer, allowedAddresses: new Set(['198.51.100.7']) });
    const http = createAppHttp({ fetch, calls: createProviderCalls(), timeoutMs: 50 }, 'slow', HOSTS);
    const url = 'https://api.example-pay.test/v2/MakeRefund';
    expect(await codeOf(http.request({ method: 'POST', url, json: {} }))).not.toBe('no refusal');
    expect(await http.request({ method: 'POST', url, json: {}, timeoutMs: 1000 })).toMatchObject({ status: 200, json: { ok: true } });
    // The ceiling holds whatever an app asks: a door can be held open a minute, never more.
    expect(MAX_APP_CALL_MS).toBe(60_000);
    expect(await codeOf(http.request({ method: 'POST', url, json: {}, timeoutMs: 10 * 60_000 }))).toBe('apps.outbound_refused');
  });
});
