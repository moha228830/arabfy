// look_at_pages (spec 11.8, DSN-8): the model's eyes. The door takes the workshop's files, has the looker draw the
// store's pages and photograph them, and gives the pictures back. It saves no theme version, takes at most three looks
// a job, writes each look to the job's ledger under the same caps as a picture, and tells a theme that does not draw
// what is wrong instead of failing. The looker is a fake here (no browser in this container); the real one is proved in
// test/themes/page-looker.browser.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { LookOutcome, LookRequest, PageLooker } from '../../src/modules/studio/application/tools/index.ts';
import { createPostgresLookLedger } from '../../src/modules/studio/infra/tools/postgres-look-ledger.ts';
import { createToolsHarness, type ToolsHarness } from './support/tools-harness.ts';

const reply = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), shots: z.array(z.object({ label: z.string(), contentType: z.literal('image/jpeg'), dataBase64: z.string() })), looksLeft: z.number() }),
  z.object({ ok: z.literal(false), message: z.string(), looksLeft: z.number() }),
]);

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const FOUR: LookOutcome = {
  kind: 'shots',
  shots: ['home 1440', 'home 390', 'product 1440', 'product 390'].map((label) => ({ label, bytes: JPEG })),
};

const seen: LookRequest[] = [];
let next: LookOutcome | Error = FOUR;
const looker: PageLooker = {
  look: (request) => {
    seen.push(request);
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  },
};

const FILES = [
  { path: 'layout/theme.liquid', encoding: 'utf8' as const, content: '<html>{{ content_for_layout }}</html>' },
  { path: 'assets/theme.css', encoding: 'utf8' as const, content: 'body{margin:0}' },
  { path: 'assets/hero.png', encoding: 'base64' as const, content: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') },
];

let h: ToolsHarness;
beforeAll(async () => {
  h = await createToolsHarness({ looker });
}, 60_000);
afterAll(async () => {
  await h.close();
});

async function look(token: string, files: readonly unknown[] = FILES) {
  const res = await h.call('look_at_pages', token, { files });
  expect(res.status).toBe(200);
  return reply.parse(res.json);
}

describe('DSN-8: look_at_pages', () => {
  it('returns the four pictures of the looker, with their labels, and what is left of the job\'s looks', async () => {
    next = FOUR;
    const job = await h.newJob();
    const answer = await look(job.token);
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.shots.map((one) => one.label)).toEqual(['home 1440', 'home 390', 'product 1440', 'product 390']);
    expect(Buffer.from(answer.shots[0]?.dataBase64 ?? '', 'base64')).toEqual(Buffer.from(JPEG));
    expect(answer.looksLeft).toBe(2);
  });

  it('hands the looker the workshop\'s own files, the binaries as bytes, and the job\'s store', async () => {
    seen.length = 0;
    const job = await h.newJob();
    await look(job.token);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.storeId).toBe(job.storeId);
    expect(seen[0]?.files['assets/theme.css']).toBe('body{margin:0}');
    expect([...(seen[0]?.binaryContents?.['assets/hero.png'] ?? [])]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it('saves no theme version and no draft of any kind', async () => {
    const job = await h.newJob();
    await look(job.token);
    const versions = await h.td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM theme_versions WHERE store_id = $1', [job.storeId]);
    expect(versions.rows[0]?.n).toBe('0');
  });

  it('refuses the fourth look with a clear message and does not run the looker for it', async () => {
    seen.length = 0;
    const job = await h.newJob();
    for (let i = 0; i < 3; i += 1) expect((await look(job.token)).ok).toBe(true);
    const fourth = await look(job.token);
    expect(fourth).toMatchObject({ ok: false, looksLeft: 0 });
    expect(!fourth.ok && fourth.message).toMatch(/used its 3 looks/u);
    expect(seen).toHaveLength(3);
  });

  it('counts the looks of each job on their own', async () => {
    const one = await h.newJob();
    const two = await h.newJob();
    for (let i = 0; i < 3; i += 1) await look(one.token);
    expect((await look(two.token)).ok).toBe(true);
  });

  it('writes each look to the job\'s ledger as a settled row at zero cost, and a look does not use up the job\'s pictures', async () => {
    const job = await h.newJob();
    for (let i = 0; i < 3; i += 1) await look(job.token);
    const rows = await h.td.admin.query<{ kind: string; status: string; cost: string; model: string; provider_id: string }>(
      'SELECT kind, status, cost_micro_usd::text AS cost, model, provider_id FROM usage_entries WHERE store_id = $1 ORDER BY created_at, id',
      [job.storeId],
    );
    expect(rows.rows).toHaveLength(3);
    for (const row of rows.rows) expect([row.kind, row.status, row.cost, row.model]).toEqual(['image', 'settled', '0', 'look']);
    expect(rows.rows[0]?.provider_id).toMatch(/^look:[0-9a-f]{32}$/u);
    // The harness allows 6 pictures a job: all six are still there after three looks.
    const images = Array.from({ length: 6 }, (_v, i) => ({ prompt: `a lamp ${String(i)}`, out: `assets/lamp-${String(i)}.jpg`, shape: 'square' }));
    const made = await h.call('generate_images', job.token, { images });
    expect(z.object({ results: z.array(z.object({ ok: z.boolean() })) }).parse(made.json).results.every((one) => one.ok)).toBe(true);
  });

  it('refuses a look once the job\'s cost cap is reached, without running the looker', async () => {
    seen.length = 0;
    const job = await h.newJob();
    await h.td.admin.query(
      `INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, status, estimate_micro_usd, cost_micro_usd, created_at, settled_at)
       VALUES ($1, '0192f0a0-0000-7000-8000-0000000000c1', $2, $3, 'model', 'settled', 0, 2000000, now(), now())`,
      [job.storeId, job.jobId, '0192f0a0-0000-7000-8000-0000000000a1'],
    );
    const answer = await look(job.token);
    expect(answer.ok).toBe(false);
    expect(!answer.ok && answer.message).toMatch(/cost limit/u);
    expect(seen).toHaveLength(0);
  });

  it('answers a theme that does not draw with the reason as text, and does not take a look for it', async () => {
    const job = await h.newJob();
    next = { kind: 'render_error', message: "index (ar): Liquid error: unknown tag 'frobnicate' in sections/hero.liquid" };
    const failed = await look(job.token);
    expect(failed).toMatchObject({ ok: false, looksLeft: 3 });
    expect(!failed.ok && failed.message).toContain('frobnicate');
    next = FOUR;
    const fixed = await look(job.token);
    expect(fixed).toMatchObject({ ok: true, looksLeft: 2 });
  });

  it('answers files outside the theme contract as text too', async () => {
    const job = await h.newJob();
    const answer = await look(job.token, [{ path: 'notes/secret.txt', encoding: 'utf8', content: 'x' }]);
    expect(answer.ok).toBe(false);
    expect(!answer.ok && answer.message).toContain('notes/secret.txt');
    expect(seen.at(-1)?.files['notes/secret.txt']).toBeUndefined();
  });

  it('says `unavailable` (503), and keeps the look, when the browser could not run', async () => {
    const job = await h.newJob();
    next = { kind: 'unavailable', reason: 'Chromium did not start' };
    const res = await h.call('look_at_pages', job.token, { files: FILES });
    expect(res.status).toBe(503);
    // The ledger says so, for the runner: looking cannot work for this job.
    const rows = await h.td.admin.query<{ error_kind: string }>("SELECT error_kind FROM usage_entries WHERE store_id = $1 AND model = 'look'", [job.storeId]);
    expect(rows.rows).toEqual([{ error_kind: 'unavailable' }]);
    expect(await createPostgresLookLedger(h.td.db).state(job.storeId, job.jobId)).toEqual({ count: 0, lastFingerprint: undefined, unavailable: true });
    next = FOUR;
    expect((await look(job.token)).ok).toBe(true);
    expect((await look(job.token)).ok).toBe(true);
    expect((await look(job.token)).ok).toBe(true);
  });

  it('refuses a job that was not asked for with the theme scope', async () => {
    const job = await h.newJob({ scopes: ['catalog'] });
    const res = await h.call('look_at_pages', job.token, { files: FILES });
    expect(res.status).toBe(403);
  });
});
