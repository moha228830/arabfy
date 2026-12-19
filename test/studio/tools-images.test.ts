// generate_images (spec §12.5, §12.6, BLD-18): a per-job count cap that stops the
// provider before it is called, a ledger row reserved BEFORE the provider is
// asked and settled with the real cost, a provider error settled as failed, and
// a result that is oversized or not a picture refused. The provider is fake; its
// key is proved to stay in the provider adapter by tools-fal.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ImageProviderError } from '../../src/modules/studio/application/tools/index.ts';
import { jpegBytes, pngBytes, webpBytes } from '../../src/modules/studio/infra/tools/fake-image-provider.ts';
import { createToolsHarness, type ToolsHarness } from './support/tools-harness.ts';

const reply = z.object({
  results: z.array(z.union([
    z.object({ out: z.string(), ok: z.literal(true), contentType: z.string(), dataBase64: z.string() }),
    z.object({ out: z.string(), ok: z.literal(false), detail: z.string() }),
  ])),
});
type Results = z.infer<typeof reply>['results'];

const image = (n: number, ext = 'jpg') => ({ prompt: `a lamp number ${String(n)}`, out: `assets/lamp-${String(n)}.${ext}`, shape: 'square' });

let h: ToolsHarness;
beforeAll(async () => {
  h = await createToolsHarness({ config: { maxImagesPerJob: 4 } });
});
afterAll(async () => {
  await h.close();
});
beforeEach(() => {
  h.provider.reset();
});

async function generate(token: string, images: object[]): Promise<{ status: number; results: Results }> {
  const res = await h.call('generate_images', token, { images });
  return { status: res.status, results: res.status === 200 ? reply.parse(res.json).results : [] };
}

describe('the per-job image count cap', () => {
  it('lets a job have its images, then refuses the rest WITHOUT calling the provider', async () => {
    const job = await h.newJob();
    const first = await generate(job.token, [image(1), image(2), image(3)]);
    expect(first.results.every((r) => r.ok)).toBe(true);
    expect(h.provider.calls).toHaveLength(3);

    const second = await generate(job.token, [image(4), image(5)]);
    expect(second.results.map((r) => r.ok)).toEqual([true, false]);
    const refused = second.results[1];
    expect(refused?.ok === false && refused.detail).toMatch(/limit of 4 images/u);
    expect(h.provider.calls).toHaveLength(4);

    const third = await generate(job.token, [image(6)]);
    expect(third.results.map((r) => r.ok)).toEqual([false]);
    expect(h.provider.calls).toHaveLength(4);
    expect(await h.ledger(job.storeId)).toHaveLength(4);
  });

  it('counts per job: another job of another store has its own images', async () => {
    const a = await h.newJob();
    const b = await h.newJob();
    await generate(a.token, [image(1), image(2), image(3), image(4)]);
    h.provider.calls.length = 0;
    const res = await generate(b.token, [image(1)]);
    expect(res.results.map((r) => r.ok)).toEqual([true]);
    expect(h.provider.calls).toHaveLength(1);
  });

  it('does not exceed the cap when two calls of one job arrive together', async () => {
    const job = await h.newJob();
    const [x, y] = await Promise.all([
      generate(job.token, [image(1), image(2), image(3)]),
      generate(job.token, [image(4), image(5), image(6)]),
    ]);
    expect(h.provider.calls).toHaveLength(4);
    expect([...x.results, ...y.results].filter((r) => r.ok)).toHaveLength(4);
    expect(await h.ledger(job.storeId)).toHaveLength(4);
  });

  it('counts a failed image as an attempt, so a broken provider cannot be hammered forever', async () => {
    const job = await h.newJob();
    h.provider.script(...Array.from({ length: 4 }, () => ({ error: new ImageProviderError('unavailable', 'down', { retryable: true, status: 503 }) })));
    await generate(job.token, [image(1), image(2), image(3), image(4)]);
    expect(h.provider.calls).toHaveLength(4);
    const after = await generate(job.token, [image(5)]);
    expect(after.results.map((r) => r.ok)).toEqual([false]);
    expect(h.provider.calls).toHaveLength(4);
  });
});

describe('the ledger (BLD-18)', () => {
  it('has the row PENDING when the provider is called, and settled with the real cost after', async () => {
    const job = await h.newJob();
    let during: Awaited<ReturnType<ToolsHarness['ledger']>> = [];
    h.provider.onCall = async () => {
      during = await h.ledger(job.storeId);
    };
    h.provider.costMicroUsd = 4200n;
    await generate(job.token, [image(1)]);
    expect(during).toMatchObject([{ kind: 'image', status: 'pending', estimate: '3000', cost: null }]);
    expect(await h.ledger(job.storeId)).toMatchObject([{ kind: 'image', status: 'settled', estimate: '3000', cost: '4200' }]);
  });

  it('refuses an image, and does not call the provider, once the job money cap is reached', async () => {
    const job = await h.newJob();
    await h.td.admin.query(
      `INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, status, estimate_micro_usd, cost_micro_usd, created_at, settled_at)
       VALUES ($1, '0192f0a0-0000-7000-8000-0000000000b1', $2, $3, 'model', 'settled', 0, 2000000, now(), now())`,
      [job.storeId, job.jobId, '0192f0a0-0000-7000-8000-0000000000a1'],
    );
    const res = await generate(job.token, [image(1)]);
    const only = res.results[0];
    expect(only?.ok).toBe(false);
    expect(only?.ok === false && only.detail).toMatch(/cost limit/u);
    expect(h.provider.calls).toHaveLength(0);
    expect(await h.ledger(job.storeId)).toHaveLength(1);
  });
});

describe('what goes wrong with the provider', () => {
  it('settles a provider error as failed at zero cost, and leaks nothing of the provider\'s message', async () => {
    const job = await h.newJob();
    h.provider.script({ error: new ImageProviderError('rate_limited', 'secret-detail: key=fal-abc', { retryable: true, status: 429 }) });
    const res = await generate(job.token, [image(1), image(2)]);
    expect(res.results.map((r) => r.ok)).toEqual([false, true]);
    const failure = res.results[0];
    expect(failure?.ok === false && failure.detail).toMatch(/rate limit|busy|try again/iu);
    expect(JSON.stringify(res)).not.toContain('fal-abc');
    expect(await h.ledger(job.storeId)).toMatchObject([
      { status: 'settled', cost: '0' },
      { status: 'settled', cost: '3000' },
    ]);
  });

  it('settles an unexpected exception as failed too, and says only that it failed', async () => {
    const job = await h.newJob();
    h.provider.script({ error: new TypeError('Cannot read properties of undefined (internal)') });
    const res = await generate(job.token, [image(1)]);
    const failure = res.results[0];
    expect(failure?.ok).toBe(false);
    expect(JSON.stringify(res)).not.toContain('internal');
    expect(await h.ledger(job.storeId)).toMatchObject([{ status: 'settled', cost: '0' }]);
  });

  it('gives up on a provider that never answers, at the timeout, and settles the row at zero', async () => {
    const slow = await createToolsHarness({ config: { imageTimeoutMs: 80 } });
    try {
      const job = await slow.newJob();
      slow.provider.script('hang');
      const res = await slow.call('generate_images', job.token, { images: [image(1)] });
      expect(res.status).toBe(200);
      const parsed = reply.parse(res.json);
      expect(parsed.results[0]?.ok).toBe(false);
      expect(await slow.ledger(job.storeId)).toMatchObject([{ status: 'settled', cost: '0' }]);
    } finally {
      await slow.close();
    }
  });

  it('refuses a result bigger than the theme image limit, but books what the provider charged', async () => {
    const small = await createToolsHarness({ config: { maxImageBytes: 1000 } });
    try {
      const job = await small.newJob();
      small.provider.script({ image: new Uint8Array([...pngBytes(), ...new Uint8Array(2000)]), costMicroUsd: 3300n });
      const res = await small.call('generate_images', job.token, { images: [image(1, 'png')] });
      const only = reply.parse(res.json).results[0];
      expect(only?.ok).toBe(false);
      expect(only?.ok === false && only.detail).toMatch(/too large/iu);
      expect(await small.ledger(job.storeId)).toMatchObject([{ status: 'settled', cost: '3300' }]);
    } finally {
      await small.close();
    }
  });

  it.each([
    ['text', new TextEncoder().encode('<html>not a picture</html>')],
    ['an SVG', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['nothing', new Uint8Array()],
  ])('refuses a result that is %s, never returning its bytes', async (_name, bytes) => {
    const job = await h.newJob();
    h.provider.script({ image: bytes, costMicroUsd: 3000n });
    const res = await generate(job.token, [image(1)]);
    const only = res.results[0];
    expect(only?.ok).toBe(false);
    expect(only?.ok === false && only.detail).toMatch(/not a (PNG|picture)|PNG, JPEG or WebP/iu);
    expect(await h.ledger(job.storeId)).toMatchObject([{ status: 'settled', cost: '3000' }]);
  });

  it('refuses a picture whose real type does not match the file extension asked for', async () => {
    const job = await h.newJob();
    h.provider.script({ image: jpegBytes() });
    const res = await generate(job.token, [image(1, 'png')]);
    const only = res.results[0];
    expect(only?.ok).toBe(false);
    expect(only?.ok === false && only.detail).toMatch(/\.png/u);
  });

  it('answers with the type the bytes really are: PNG, JPEG and WebP', async () => {
    const job = await h.newJob();
    h.provider.formats = ['png', 'jpeg', 'webp'];
    h.provider.script({ image: pngBytes() }, { image: jpegBytes() }, { image: webpBytes() });
    const res = await generate(job.token, [image(1, 'png'), image(2, 'jpeg'), image(3, 'webp')]);
    expect(res.results.map((r) => r.ok && r.contentType)).toEqual(['image/png', 'image/jpeg', 'image/webp']);
  });
});

describe('what is refused before any money is reserved', () => {
  it('refuses an Arabic prompt, as nobel does, because the generator draws something else from it', async () => {
    const job = await h.newJob();
    const res = await generate(job.token, [{ prompt: 'زجاجة عطر على رخام', out: 'assets/a.jpg', shape: 'square' }]);
    const only = res.results[0];
    expect(only?.ok).toBe(false);
    expect(only?.ok === false && only.detail).toMatch(/English/u);
    expect(h.provider.calls).toHaveLength(0);
    expect(await h.ledger(job.storeId)).toEqual([]);
  });

  it('refuses a format the provider cannot make (WebP and AVIF by default), without a ledger row', async () => {
    const job = await h.newJob();
    const res = await generate(job.token, [image(1, 'webp'), image(2, 'avif'), image(3, 'jpeg')]);
    expect(res.results.map((r) => r.ok)).toEqual([false, false, true]);
    expect(h.provider.calls).toHaveLength(1);
    expect(await h.ledger(job.storeId)).toHaveLength(1);
  });
});
