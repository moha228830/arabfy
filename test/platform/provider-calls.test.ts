// SCL-15 (spec 18.1): no call to an outside provider happens inside a database transaction, every provider has a
// timeout, and a circuit breaker opens after 5 failures in a row for a minute and closes after a success.
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { createProviderCalls, ProviderCircuitOpenError, ProviderTimeoutError, type ProviderCalls } from '../../src/kernel/providers/provider-calls.ts';
import { runInTrace } from '../../src/kernel/request-scope.ts';
import { createHttpMailPost } from '../../src/kernel/mail/http-mail.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

interface Seen {
  readonly provider: string;
  readonly outcome: string;
  readonly seconds: number;
}

function rig() {
  const clock = createFixedClock('2026-12-24T10:00:00Z');
  const metrics: Seen[] = [];
  const lines: { event: string; fields: Record<string, unknown> }[] = [];
  const calls = createProviderCalls({
    clock,
    metrics: { providerCall: (call) => metrics.push(call) },
    log: (event, fields) => lines.push({ event, fields: { ...fields } }),
  });
  return { clock, metrics, lines, calls };
}

function portOf(server: Server): number {
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
}

const boom = (): Promise<never> => Promise.reject(new Error('provider down'));

async function failTimes(client: ReturnType<ProviderCalls['client']>, times: number): Promise<void> {
  for (let i = 0; i < times; i += 1) await client.call(boom).catch(() => undefined);
}

let td: TestDatabase;
beforeAll(async () => {
  td = await createTestDatabase();
});
afterAll(async () => {
  await td.drop();
});

describe('no provider call inside a transaction', () => {
  const STORE = '7a1f0c52-3d0e-4b57-9a54-6f1d2b8c9e10';

  it('refuses inside withStore and never runs the call', async () => {
    const { calls } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    let ran = false;
    await expect(
      td.db.withStore(STORE, () =>
        client.call(() => {
          ran = true;
          return Promise.resolve('sent');
        }),
      ),
    ).rejects.toMatchObject({ code: 'providers.inside_transaction' });
    expect(ran).toBe(false);
  });

  it('refuses inside withPlatform too', async () => {
    const { calls } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    await expect(td.db.withPlatform(() => client.call(() => Promise.resolve(1)))).rejects.toMatchObject({ code: 'providers.inside_transaction' });
  });

  it('does not count the refusal against the provider', async () => {
    const { calls } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    for (let i = 0; i < 6; i += 1) await td.db.withPlatform(() => client.call(() => Promise.resolve(1))).catch(() => undefined);
    expect(await client.call(() => Promise.resolve('fine'))).toBe('fine');
  });

  it('runs once the transaction has ended', async () => {
    const { calls } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    await td.db.withPlatform(() => Promise.resolve());
    expect(await client.call(() => Promise.resolve('sent'))).toBe('sent');
  });
});

describe('the timeout', () => {
  it('stops a call that does not answer, aborts its signal and says timeout', async () => {
    const { calls, metrics } = rig();
    const client = calls.client('slow', { timeoutMs: 50 });
    let aborted = false;
    const started = Date.now();
    await expect(
      client.call(
        (signal) =>
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('aborted'));
            });
          }),
      ),
    ).rejects.toBeInstanceOf(ProviderTimeoutError);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(aborted).toBe(true);
    expect(metrics.map((m) => m.outcome)).toEqual(['timeout']);
  });

  it('cuts a real HTTP request that never gets an answer', async () => {
    const hung: Server = createServer(() => undefined);
    await new Promise<void>((resolve) => hung.listen(0, '127.0.0.1', resolve));
    try {
      const { calls } = rig();
      const client = calls.client('mail', { timeoutMs: 100 });
      const port = portOf(hung);
      await expect(client.call((signal) => fetch(`http://127.0.0.1:${String(port)}/`, { signal }))).rejects.toBeInstanceOf(ProviderTimeoutError);
    } finally {
      hung.closeAllConnections();
      hung.close();
    }
  });

  it('leaves a stream alone once the call has answered', async () => {
    const { calls } = rig();
    const client = calls.client('model', { timeoutMs: 50 });
    const seen = await client.call((signal) => Promise.resolve(signal));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(seen.aborted).toBe(false);
  });

  it('is not a failure of the provider when the caller itself gives up', async () => {
    const { calls } = rig();
    const client = calls.client('model', { timeoutMs: 1000 });
    for (let i = 0; i < 6; i += 1) {
      const stop = new AbortController();
      const pending = client.call((signal) => new Promise<never>((_r, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')))), { signal: stop.signal });
      stop.abort();
      await pending.catch(() => undefined);
    }
    expect(await client.call(() => Promise.resolve('fine'))).toBe('fine');
  });
});

describe('the circuit breaker', () => {
  it('opens after 5 failures in a row and refuses the next call without making it', async () => {
    const { calls, metrics } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    await failTimes(client, 5);
    let made = false;
    await expect(
      client.call(() => {
        made = true;
        return Promise.resolve(1);
      }),
    ).rejects.toBeInstanceOf(ProviderCircuitOpenError);
    expect(made).toBe(false);
    expect(metrics.map((m) => m.outcome)).toEqual(['error', 'error', 'error', 'error', 'error', 'circuit_open']);
  });

  it('stays closed when a success comes between the failures', async () => {
    const { calls } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    await failTimes(client, 4);
    await client.call(() => Promise.resolve(1));
    await failTimes(client, 4);
    expect(await client.call(() => Promise.resolve('still closed'))).toBe('still closed');
  });

  it('lets one trial call through after a minute and closes on its success', async () => {
    const { calls, clock } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    await failTimes(client, 5);
    clock.advance(59_000);
    await expect(client.call(() => Promise.resolve(1))).rejects.toBeInstanceOf(ProviderCircuitOpenError);
    clock.advance(1_000);
    expect(await client.call(() => Promise.resolve('trial'))).toBe('trial');
    // Closed again: failures count from zero, so four more do not open it.
    await failTimes(client, 4);
    expect(await client.call(() => Promise.resolve('open for business'))).toBe('open for business');
  });

  it('opens again for another minute when the trial fails', async () => {
    const { calls, clock } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    await failTimes(client, 5);
    clock.advance(60_000);
    await client.call(boom).catch(() => undefined);
    await expect(client.call(() => Promise.resolve(1))).rejects.toBeInstanceOf(ProviderCircuitOpenError);
    clock.advance(60_000);
    expect(await client.call(() => Promise.resolve('back'))).toBe('back');
  });

  it('lets only one trial call through while it runs', async () => {
    const { calls, clock } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    await failTimes(client, 5);
    clock.advance(60_000);
    const gate = Promise.withResolvers<string>();
    const trial = client.call(() => gate.promise);
    await expect(client.call(() => Promise.resolve('second'))).rejects.toBeInstanceOf(ProviderCircuitOpenError);
    gate.resolve('first');
    expect(await trial).toBe('first');
  });

  it('keeps one breaker per provider', async () => {
    const { calls } = rig();
    await failTimes(calls.client('mail', { timeoutMs: 1000 }), 5);
    expect(await calls.client('model', { timeoutMs: 1000 }).call(() => Promise.resolve('fine'))).toBe('fine');
  });

  it('counts only the failures the provider says are its own', async () => {
    const { calls } = rig();
    const client = calls.client('mail', { timeoutMs: 1000, countsAsFailure: () => false });
    await failTimes(client, 8);
    expect(await client.call(() => Promise.resolve('fine'))).toBe('fine');
  });

  it('counts an answer the caller calls unwell, though nothing was thrown', async () => {
    const { calls, metrics } = rig();
    const client = calls.client('model', { timeoutMs: 1000 });
    for (let i = 0; i < 5; i += 1) await client.call(() => Promise.resolve({ status: 503 }), { unwell: (answer) => answer.status >= 500 });
    await expect(client.call(() => Promise.resolve({ status: 200 }))).rejects.toBeInstanceOf(ProviderCircuitOpenError);
    expect(metrics.map((m) => m.outcome)).toEqual(['error', 'error', 'error', 'error', 'error', 'circuit_open']);
  });

  it('shares the breaker between clients of the same provider', async () => {
    const { calls } = rig();
    await failTimes(calls.client('mail', { timeoutMs: 1000 }), 5);
    await expect(calls.client('mail', { timeoutMs: 1000 }).call(() => Promise.resolve(1))).rejects.toBeInstanceOf(ProviderCircuitOpenError);
  });
});

describe('what a call leaves behind', () => {
  it('writes one log line with the provider, the outcome, the duration and the trace id, and a metric', async () => {
    const { calls, lines, metrics } = rig();
    const client = calls.client('mail', { timeoutMs: 1000 });
    await runInTrace('trace-abc-123', () => client.call(() => Promise.resolve(1)));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: 'provider.call', fields: { provider: 'mail', outcome: 'ok', trace_id: 'trace-abc-123' } });
    expect(typeof lines[0]?.fields['duration_ms']).toBe('number');
    expect(metrics).toHaveLength(1);
    expect(metrics[0]).toMatchObject({ provider: 'mail', outcome: 'ok' });
  });

  it('never puts the error text in the line: it may carry an address', async () => {
    const { calls, lines } = rig();
    await calls.client('mail', { timeoutMs: 1000 }).call(() => Promise.reject(new Error('rejected someone@example.com'))).catch(() => undefined);
    expect(JSON.stringify(lines)).not.toContain('someone@example.com');
    expect(lines[0]?.fields['outcome']).toBe('error');
  });
});

describe('the mail transport goes through it', () => {
  it('is cut by the provider timeout and counted as a mail call', async () => {
    const hung: Server = createServer(() => undefined);
    await new Promise<void>((resolve) => hung.listen(0, '127.0.0.1', resolve));
    try {
      const { calls, metrics } = rig();
      const port = portOf(hung);
      const post = createHttpMailPost({ url: `http://127.0.0.1:${String(port)}/`, key: 'k', from: 'a@example.com', providers: calls, timeoutMs: 100 });
      await expect(post({ to: 'b@example.com', subject: 's', text: 't' })).rejects.toThrow();
      expect(metrics.map((m) => `${m.provider}:${m.outcome}`)).toEqual(['mail:timeout']);
    } finally {
      hung.closeAllConnections();
      hung.close();
    }
  });
});
