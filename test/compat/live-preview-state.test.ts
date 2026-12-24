// Spec 11.8 on nobel's page: while a build shows its work on the preview address, `/state` says so with a number that
// moves with every new snapshot (the page reloads its frame when it moves), and a first build, which has no version to
// point an address at, is given the build's own address. A build that shows nothing leaves the answer as it was.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { compatRoutes, installAttachmentBody } from '../../src/modules/compat/http/routes.ts';
import type { CompatDeps } from '../../src/modules/compat/index.ts';
import { ACCOUNT_A, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createFakes, field, NOW, URLS } from './kit.ts';
import { createFakeStudio, type FakeStudio } from './studio-fake.ts';

let fx: Fixture;
let studio: FakeStudio;
let showing: { token: string; seq: number } | undefined;
let state: () => Promise<unknown>;

beforeEach(async () => {
  showing = undefined;
  const fakes = createFakes();
  studio = createFakeStudio();
  const deps: CompatDeps = { identity: fakes.identity, stores: fakes.stores, clock: createFixedClock(NOW), urls: { ...URLS, port: 8443 }, studio: { ...studio.studio, live: () => Promise.resolve(showing) } };
  fx = await createFixture({ bare: true, prepare: installAttachmentBody, extra: [compatRoutes(deps, { pollMs: 20, keepAliveMs: 10_000 })] });
  const token = fx.login(ACCOUNT_A);
  const base = `/api/projects/${fakes.addStore(ACCOUNT_A.id, { subdomain: 'perfumes' }).id}`;
  state = async () => JSON.parse((await fx.server.app.inject({ method: 'GET', url: `${base}/state`, headers: { authorization: `Bearer ${token}` } })).body) as unknown;
});
afterEach(async () => {
  await fx.server.close();
});

describe('the preview of a store whose build shows its work', () => {
  it('says nothing about a live build when none shows anything', async () => {
    studio.addVersion({ status: 'published' });
    expect(field(field(await state(), 'preview'), 'live')).toBeUndefined();
  });

  it('keeps the address of the draft and adds a number that moves with every snapshot', async () => {
    const version = studio.addVersion({ status: 'published' });
    showing = { token: 'a'.repeat(20), seq: 4 };
    const first = field(await state(), 'preview');
    showing = { token: 'a'.repeat(20), seq: 5 };
    const second = field(await state(), 'preview');
    expect([field(first, 'live'), field(second, 'live')]).toEqual([4, 5]);
    // The address is the draft's, not the build's: the server decides what that address shows.
    expect(String(field(second, 'url'))).not.toContain('a'.repeat(20));
    expect(studio.issued.every((issued) => issued.endsWith(`:${version.id}`))).toBe(true);
  });

  it('gives a first build, which has no version, the address of the build itself', async () => {
    showing = { token: 'b'.repeat(20), seq: 1 };
    const preview = field(await state(), 'preview');
    expect(String(field(preview, 'url'))).toContain(`${'b'.repeat(20)}--perfumes.`);
    expect(field(preview, 'live')).toBe(1);
    expect(studio.issued).toEqual([]);
  });
});
