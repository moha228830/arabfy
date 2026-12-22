// BLD-21, the tool door's half: the job token is checked on every call, with the
// scope the tool needs. A token of a job that ended, was cancelled or is waiting
// for the merchant is refused, a token without the scope is refused, and in every
// refusal nothing ran: the gate, the image provider and the ledger heard nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TOOL_SCOPES } from '../../src/modules/studio/application/tools/index.ts';
import { TOOL_NAMES } from '../../src/modules/studio/domain/tools.ts';
import { createToolsHarness, type ToolsHarness } from './support/tools-harness.ts';

const refusal = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

const BODY: Record<string, unknown> = {
  check_theme: { files: [] },
  generate_images: { images: [{ prompt: 'a lamp', out: 'assets/lamp.jpg', shape: 'square' }] },
  read_store: {},
  upsert_products: { products: [{ titleEn: 'x' }] },
  upsert_collections: { collections: [{ titleEn: 'x' }] },
  define_content_type: { handle: 'menu', nameAr: 'x', nameEn: 'x', fields: [] },
  upsert_entries: { type: 'menu', entries: [{ values: {} }] },
  upsert_pages: { pages: [{ handle: 'about', titleEn: 'x' }] },
  read_upload: {},
  look_at_pages: { files: [] },
  product_images: { images: [{ productId: '00000000-0000-4000-8000-000000000001', prompt: 'a lamp' }] },
};

let h: ToolsHarness;
beforeAll(async () => {
  h = await createToolsHarness({
    store: { read: () => Promise.resolve(emptySnapshot), sample: () => Promise.resolve(emptySnapshot) },
  });
});
afterAll(async () => {
  await h.close();
});

const emptySnapshot = {
  source: 'sample' as const,
  name: 'x',
  currency: 'QAR',
  locales: ['ar'],
  totalProducts: 0,
  products: [],
  totalCollections: 0,
  collections: [],
  contentTypes: [],
};

async function nothingRan(storeId: string | undefined, before: { gate: number; provider: number }): Promise<void> {
  expect(h.gateCalls.count).toBe(before.gate);
  expect(h.provider.calls.length).toBe(before.provider);
  if (storeId !== undefined) expect(await h.ledger(storeId)).toEqual([]);
}

function snapshot(): { gate: number; provider: number } {
  return { gate: h.gateCalls.count, provider: h.provider.calls.length };
}

describe('BLD-21: the token at the tool door', () => {
  it.each(TOOL_NAMES)('%s refuses a missing, malformed, unknown or non-bearer token with 401, and nothing runs', async (tool) => {
    const before = snapshot();
    for (const token of [undefined, '', 'nope', 'ffffffff-ffff-ffff-ffff-ffffffffffff.abc']) {
      const res = await h.call(tool, token, BODY[tool]);
      expect(res.status, String(token)).toBe(401);
      expect(refusal.parse(res.json).error.code).toBe('unauthenticated');
      expect(res.headers['www-authenticate']).toBe('Bearer');
    }
    const basic = await h.app.inject({ method: 'POST', url: `/tools/${tool}`, headers: { authorization: 'Basic abc', 'content-type': 'application/json' }, payload: '{}' });
    expect(basic.statusCode).toBe(401);
    await nothingRan(undefined, before);
  });

  it('a live token works, and the same token is dead the moment the job is cancelled', async () => {
    const job = await h.newJob();
    expect((await h.call('check_theme', job.token, BODY['check_theme'])).status).toBe(200);
    expect((await h.jobs.cancel({ storeId: job.storeId, jobId: job.jobId })).ok).toBe(true);
    const before = snapshot();
    for (const tool of TOOL_NAMES) {
      const res = await h.call(tool, job.token, BODY[tool]);
      expect(res.status, tool).toBe(401);
    }
    await nothingRan(job.storeId, before);
  });

  it('refuses the token of a job that ended, in every tool', async () => {
    const job = await h.newJob();
    await h.jobs.claimJob({ storeId: job.storeId, jobId: job.jobId, owner: 'w1' });
    const done = await h.jobs.transition({ storeId: job.storeId, jobId: job.jobId, from: 'running', to: 'failed', reason: 'fatal', owner: 'w1', failureReason: 'engine_error' });
    expect(done.ok).toBe(true);
    const before = snapshot();
    for (const tool of TOOL_NAMES) expect((await h.call(tool, job.token, BODY[tool])).status, tool).toBe(401);
    await nothingRan(job.storeId, before);
  });

  it('refuses a job that is waiting for the merchant, and takes the token again once the merchant answers', async () => {
    const job = await h.newJob();
    await h.jobs.claimJob({ storeId: job.storeId, jobId: job.jobId, owner: 'w1' });
    const asked = await h.jobs.ask({ storeId: job.storeId, jobId: job.jobId, owner: 'w1', text: 'Which colour?' });
    expect(asked.ok).toBe(true);
    const before = snapshot();
    for (const tool of TOOL_NAMES) expect((await h.call(tool, job.token, BODY[tool])).status, tool).toBe(401);
    await nothingRan(job.storeId, before);

    const answered = await h.jobs.answer({ storeId: job.storeId, jobId: job.jobId, text: 'Blue' });
    expect(answered.ok).toBe(true);
    expect((await h.call('check_theme', job.token, BODY['check_theme'])).status).toBe(200);
  });

  it('asks the verifier on every request: the token is not remembered', async () => {
    const job = await h.newJob();
    expect((await h.call('read_store', job.token, {})).status).toBe(200);
    await h.jobs.cancel({ storeId: job.storeId, jobId: job.jobId });
    expect((await h.call('read_store', job.token, {})).status).toBe(401);
  });
});

describe('BLD-21: the scope each tool needs', () => {
  it.each(TOOL_NAMES)('%s needs its own scope: a job without it is refused with 403, and nothing runs', async (tool) => {
    const needed = TOOL_SCOPES[tool];
    const job = await h.newJob({ scopes: (['theme', 'catalog', 'content'] as const).filter((scope) => scope !== needed) });
    const before = snapshot();
    const res = await h.call(tool, job.token, BODY[tool]);
    expect(res.status).toBe(403);
    expect(refusal.parse(res.json).error.code).toBe('scope_missing');
    await nothingRan(job.storeId, before);
  });

  it('a job with theme among other scopes is allowed', async () => {
    const job = await h.newJob({ scopes: ['catalog', 'theme'] });
    expect((await h.call('read_store', job.token, {})).status).toBe(200);
  });

  it('puts every refusal in the audit trail, with the job when the token was good, and never the token', async () => {
    const before = h.audit.length;
    const job = await h.newJob({ scopes: ['content'] });
    await h.call('check_theme', job.token, BODY['check_theme']);
    await h.call('check_theme', 'bad-token-value', BODY['check_theme']);
    const mine = h.audit.slice(before);
    expect(mine).toMatchObject([
      { tool: 'check_theme', outcome: 'refused', code: 'scope_missing', status: 403, jobId: job.jobId, storeId: job.storeId },
      { tool: 'check_theme', outcome: 'refused', code: 'unauthenticated', status: 401 },
    ]);
    expect(mine[1]?.jobId).toBeUndefined();
    expect(h.lines.join('\n')).not.toContain('bad-token-value');
    expect(h.lines.join('\n')).not.toContain(job.token);
  });
});
