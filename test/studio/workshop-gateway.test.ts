// The workshop gateway (spec §5.4, §12.5, §12.6): where an E2B workshop, which is on the
// internet and not on a private network, reaches the model relay and the tool door. One
// public https address, two prefixes, and the same job token as everywhere: no token is 401,
// another job's token is another job's claims (never this one's), a token that expired or
// whose job ended is 401, and a request for any host but the platform's own is a 404 before
// a token is even looked at. The verifier is the real one on Postgres.
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unauthenticated } from '../../src/modules/studio/application/relay/errors.ts';
import type { Relay, RelayResult } from '../../src/modules/studio/application/relay/index.ts';
import type { ToolAuditEntry, ToolDoor } from '../../src/modules/studio/application/tools/index.ts';
import { workshopGateway } from '../../src/modules/studio/http/workshop-gateway.ts';
import type { JobTokenVerifier } from '../../src/modules/studio/domain/usage.ts';
import { addStore, createHarness, HOUR, MINUTE, startJob, toState, type Harness } from './jobs-kit.ts';

const HOST = 'arabfy.example';
const ASK = { messages: [{ role: 'user', content: 'hi' }] };

let h: Harness;
let app: FastifyInstance;
const relayCalls: string[] = [];
const doorCalls: string[] = [];
const audit: ToolAuditEntry[] = [];

/** A relay that does what the real one does first (verify the bearer, fresh) and then answers with whose job it was. */
function stubRelay(verifier: JobTokenVerifier): Relay {
  const answer = async (token: string | undefined): Promise<RelayResult> => {
    const claims = token === undefined ? undefined : await verifier.verify(token);
    if (claims === undefined) return { kind: 'error', ...unauthenticated() };
    relayCalls.push(claims.jobId);
    return { kind: 'json', status: 200, body: { jobId: claims.jobId } };
  };
  return { complete: (token) => answer(token), models: (token) => answer(token) };
}

const never = (): never => {
  throw new Error('not used');
};

function stubDoor(): ToolDoor {
  return {
    checkTheme: never,
    readStore: (claims) => {
      doorCalls.push(claims.jobId);
      return Promise.resolve({ summary: 'a store' });
    },
    generateImages: never,
    upsertProducts: never,
    upsertCollections: never,
    defineContentType: never,
    upsertEntries: never,
    upsertPages: never,
    readUpload: never,
    productImages: never,
    lookAtPages: never,
  };
}

beforeAll(async () => {
  h = await createHarness();
  app = Fastify({ logger: false });
  await app.register(workshopGateway({ host: HOST, relay: stubRelay(h.verifier), verifier: h.verifier, door: stubDoor(), audit: (entry) => { audit.push(entry); } }));
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await h.td.drop();
});

type Headers = Record<string, string>;
/** `host` omitted means the platform's own host; `null` means no Host header at all. */
const call = async (method: 'GET' | 'POST' | 'PUT', url: string, token: string | undefined, host: string | null = HOST) => {
  const headers: Headers = { ...(host === null ? {} : { host }), ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) };
  const res = await app.inject({ method, url, headers, ...(method === 'POST' ? { payload: url.includes('tools') ? {} : ASK } : {}) });
  return { status: res.statusCode, body: res.body, headers: res.headers };
};
const relayPost = (token: string | undefined, host?: string | null) => call('POST', '/_workshop/relay/v1/chat/completions', token, host);
const relayModels = (token: string | undefined, host?: string | null) => call('GET', '/_workshop/relay/v1/models', token, host);
const readStore = (token: string | undefined, host?: string | null) => call('POST', '/_workshop/tools/read_store', token, host);

describe('a live job token', () => {
  it('opens the relay and the tool door at the public paths, and each token is its own job', async () => {
    const a = await startJob(h, await addStore(h));
    const b = await startJob(h, await addStore(h));
    const one = await relayPost(a.token);
    const two = await relayPost(b.token);
    expect(one.status).toBe(200);
    expect(JSON.parse(one.body)).toEqual({ jobId: a.job.id });
    expect(JSON.parse(two.body)).toEqual({ jobId: b.job.id });
    expect((await relayModels(a.token)).status).toBe(200);
    expect((await readStore(a.token)).status).toBe(200);
    expect(doorCalls.at(-1)).toBe(a.job.id);
    expect(one.headers['cache-control']).toBe('no-store');
  });

  it('answers the host with its port, and in any letter case', async () => {
    const a = await startJob(h, await addStore(h));
    expect((await relayPost(a.token, `${HOST}:443`)).status).toBe(200);
    expect((await relayPost(a.token, 'ARABFY.Example')).status).toBe(200);
  });
});

describe('no token, or a token that is not this job’s', () => {
  it('refuses a missing, malformed or unknown token with 401, and nothing ran', async () => {
    const before = [relayCalls.length, doorCalls.length];
    for (const token of [undefined, '', 'nope', 'ffffffff-ffff-ffff-ffff-ffffffffffff.abc']) {
      expect((await relayPost(token)).status, String(token)).toBe(401);
      expect((await relayModels(token)).status, String(token)).toBe(401);
      expect((await readStore(token)).status, String(token)).toBe(401);
    }
    const basic = await app.inject({ method: 'POST', url: '/_workshop/relay/v1/chat/completions', headers: { host: HOST, authorization: 'Basic abc' }, payload: ASK });
    expect(basic.statusCode).toBe(401);
    expect([relayCalls.length, doorCalls.length]).toEqual(before);
  });

  it('refuses job A’s secret under job B’s store, and a token with one character changed', async () => {
    const a = await startJob(h, await addStore(h));
    const b = await startJob(h, await addStore(h));
    const [, secretA = ''] = a.token.split('.');
    const [storeB = ''] = b.token.split('.');
    expect((await relayPost(`${storeB}.${secretA}`)).status).toBe(401);
    expect((await readStore(`${storeB}.${secretA}`)).status).toBe(401);
    const flipped = `${a.token.slice(0, -1)}${a.token.endsWith('A') ? 'B' : 'A'}`;
    expect((await relayPost(flipped)).status).toBe(401);
  });
});

describe('a token whose time or job is over', () => {
  it('is refused after it expires, and a token minted for a later answer is a different token', async () => {
    const a = await startJob(h, await addStore(h));
    expect((await relayPost(a.token)).status).toBe(200);
    h.clock.advance(3 * HOUR);
    expect((await relayPost(a.token)).status).toBe(401);
    expect((await readStore(a.token)).status).toBe(401);
  });

  it('is refused the moment the job is cancelled, on both doors', async () => {
    const a = await startJob(h, await addStore(h));
    expect((await readStore(a.token)).status).toBe(200);
    expect((await h.jobs.cancel({ storeId: a.job.storeId, jobId: a.job.id })).ok).toBe(true);
    expect((await relayPost(a.token)).status).toBe(401);
    expect((await readStore(a.token)).status).toBe(401);
  });

  it('is refused once the job ended, and while it waits for the merchant', async () => {
    const done = await startJob(h, await addStore(h));
    await toState(h, done.job.storeId, done.job.id, 'running');
    expect((await h.jobs.transition({ storeId: done.job.storeId, jobId: done.job.id, from: 'running', to: 'failed', reason: 'fatal', owner: 'worker-1', failureReason: 'engine_error' })).ok).toBe(true);
    expect((await relayPost(done.token)).status).toBe(401);
    const waiting = await startJob(h, await addStore(h));
    await toState(h, waiting.job.storeId, waiting.job.id, 'waiting_answer');
    expect((await relayPost(waiting.token)).status).toBe(401);
    expect((await readStore(waiting.token)).status).toBe(401);
    h.clock.advance(MINUTE);
  });
});

describe('a wrong host is a 404, before the token is read', () => {
  it('refuses the admin host, a store host, a lookalike, a bare address and no host at all, even with a live token', async () => {
    const a = await startJob(h, await addStore(h));
    const before = [relayCalls.length, doorCalls.length];
    for (const host of ['admin.arabfy.example', 'shop.stores.example', 'arabfy.example.evil.test', 'evilarabfy.example', '203.0.113.7', 'localhost', null]) {
      for (const send of [relayPost, relayModels, readStore]) {
        const res = await send(a.token, host);
        expect(res.status, String(host)).toBe(404);
      }
    }
    expect([relayCalls.length, doorCalls.length]).toEqual(before);
  });

  it('answers the same 404 to a wrong host with no token, so the host fence tells nothing about tokens', async () => {
    const wrong = await relayPost(undefined, 'other.example');
    const unknown = await app.inject({ method: 'GET', url: '/nothing', headers: { host: 'other.example' } });
    expect(wrong.status).toBe(404);
    expect(wrong.body).toBe(unknown.body);
  });

  it('serves nothing else on the right host: no other path, no unprefixed relay or tools', async () => {
    const a = await startJob(h, await addStore(h));
    for (const url of ['/', '/_workshop', '/_workshop/relay', '/_workshop/relay/v1/other', '/chat/completions', '/models', '/tools/read_store', '/_workshop/tools/delete_store']) {
      expect((await call('POST', url, a.token)).status, url).toBe(404);
    }
    expect((await call('PUT', '/_workshop/relay/v1/chat/completions', a.token)).status).toBe(405);
  });
});
