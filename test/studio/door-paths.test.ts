// The runner tells the engine to find the relay and the tool door at DEFAULT_DOOR_PATHS on the
// private network. These tests send the engine's own requests to the listeners as the program
// mounts them: a mismatch here is a build that fails on its first model call.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { doorApps, type DoorApps } from '../../src/compose/studio-doors.ts';
import { unauthenticated } from '../../src/modules/studio/application/relay/errors.ts';
import type { Relay, RelayResult } from '../../src/modules/studio/application/relay/index.ts';
import type { ToolDoor } from '../../src/modules/studio/application/tools/index.ts';
import { DEFAULT_DOOR_PATHS } from '../../src/modules/studio/infra/runner/create-runner.ts';
import type { JobTokenVerifier } from '../../src/modules/studio/domain/usage.ts';
import { addStore, createHarness, startJob, type Harness } from './jobs-kit.ts';

let h: Harness;
let apps: DoorApps;

function stubRelay(verifier: JobTokenVerifier): Relay {
  const answer = async (token: string | undefined): Promise<RelayResult> => {
    const claims = token === undefined ? undefined : await verifier.verify(token);
    if (claims === undefined) return { kind: 'error', ...unauthenticated() };
    return { kind: 'json', status: 200, body: { jobId: claims.jobId } };
  };
  return { complete: (token) => answer(token), models: (token) => answer(token) };
}

const never = (): never => {
  throw new Error('not used');
};

const door: ToolDoor = {
  checkTheme: never,
  readStore: () => Promise.resolve({ summary: 'a store' }),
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

beforeAll(async () => {
  h = await createHarness();
  apps = doorApps({ relay: stubRelay(h.verifier), verifier: h.verifier, door, audit: () => undefined });
  await Promise.all([apps.relay.ready(), apps.tools.ready()]);
});
afterAll(async () => {
  await Promise.all([apps.relay.close(), apps.tools.close()]);
  await h.td.drop();
});

describe('the engine reaches the doors where the runner says they are', () => {
  it('the relay answers a model call at the runner’s relay path', async () => {
    const { token } = await startJob(h, await addStore(h));
    const res = await apps.relay.inject({
      method: 'POST',
      url: `${DEFAULT_DOOR_PATHS.relay}/chat/completions`,
      headers: { authorization: `Bearer ${token}` },
      payload: { messages: [{ role: 'user', content: 'hi' }] },
    });
    expect(res.statusCode).toBe(200);
  });

  it('the tool door answers a tool call at the runner’s tools path', async () => {
    const { token } = await startJob(h, await addStore(h));
    const res = await apps.tools.inject({
      method: 'POST',
      url: `${DEFAULT_DOOR_PATHS.tools}/read_store`,
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
  });
});
