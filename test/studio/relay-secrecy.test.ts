// The provider key lives at the relay and nowhere else: it must not appear in any
// response the engine can read, in any log line, in a thrown error, or in the
// ledger, even when the provider itself echoes it back in an error body.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ASK, PROVIDER_KEY, createHarness, type Harness } from './support/relay-harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

describe('the provider key never leaves the relay', () => {
  it('is sent to the provider as a Bearer, and only there', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    await h.post(token, ASK);
    expect(h.provider.requests[0]?.headers['authorization']).toBe(`Bearer ${PROVIDER_KEY}`);
    // Not in the URL, and not in the body the provider received.
    expect(h.provider.requests[0]?.url).not.toContain(PROVIDER_KEY);
    expect(h.provider.requests[0]?.raw).not.toContain(PROVIDER_KEY);
  });

  it('appears in no response, no log line and no ledger row, even when the provider echoes it', async () => {
    const echo = JSON.stringify({ error: { message: `bad key ${PROVIDER_KEY}`, authorization: `Bearer ${PROVIDER_KEY}` } });
    const seen: string[] = [];
    const record = (res: { status: number; body: string; headers?: Record<string, unknown> }): void => {
      seen.push(res.body, JSON.stringify(res.headers ?? {}));
    };

    for (const status of [400, 401, 402, 429, 500, 503]) {
      const { token } = await h.newJob();
      h.provider.setScript({ status, body: echo, retryAfter: '1' });
      record(await h.post(token, ASK));
    }
    for (const stream of [false, true]) {
      const { token, claims } = await h.newJob();
      h.provider.setScript({ status: 200, text: 'ok', cost: 0.001 });
      record(await h.post(token, { ...ASK, stream }));
      const rows = await h.td.admin.query('SELECT * FROM usage_entries WHERE store_id = $1', [claims.storeId]);
      seen.push(JSON.stringify(rows.rows, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)));
    }
    record(await h.get((await h.newJob()).token, '/models'));
    record(await h.post(undefined, ASK));
    record(await h.post('wrong', ASK));
    record(await h.post((await h.newJob()).token, { ...ASK, provider: 'x' }));

    const everything = [...seen, ...h.logs].join('\n');
    expect(everything).not.toContain(PROVIDER_KEY);
    expect(everything).not.toContain('sk-or-');
    // The log is not silent: it says what happened, without the provider's words.
    expect(h.logs.some((l) => l.startsWith('relay.provider_error'))).toBe(true);
  });

  it('the provider is never told the job token', async () => {
    const { token } = await h.newJob();
    h.provider.setScript({ status: 200 });
    await h.post(token, ASK);
    expect(JSON.stringify(h.provider.requests[0]?.headers)).not.toContain(token);
  });
});
