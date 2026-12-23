// The tool door (spec §12.5), each tool's happy path through the HTTP plugin,
// with the real job-token verifier and Postgres underneath: check_theme runs the
// real theme gate (b1 to b6 only, as advice), read_store reads the job's own
// store or falls back to the sample store, generate_images makes pictures and
// writes their cost to the ledger.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { advisoryBrowser, type GateRunner } from '../../src/modules/studio/application/tools/index.ts';
import { createStorefrontStoreReader } from '../../src/modules/studio/infra/tools/storefront-store-reader.ts';
import { createPostgresStoreFacts } from '../../src/modules/studio/infra/tools/postgres-store-facts.ts';
import { pngBytes } from '../../src/modules/studio/infra/tools/fake-image-provider.ts';
import { runGate } from '../../src/modules/themes/index.ts';
import { createGateDeps } from '../../src/modules/themes/infra/gate/index.ts';
import { openStorefrontData } from '../../src/modules/themes/infra/data/open.ts';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { CONTENT_SEEDS } from '../../src/modules/themes/infra/data/sample-data.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { seedCollection, seedContentType, seedProduct } from '../themes/db-seed.ts';
import { BASE_DIR } from '../themes/fixtures/gate/helpers.ts';
import { createToolsHarness, type ToolsHarness } from './support/tools-harness.ts';

const checkReply = z.object({ passed: z.boolean(), problems: z.array(z.object({ code: z.string(), file: z.string().optional(), message: z.string() })) });
const imagesReply = z.object({
  results: z.array(z.union([
    z.object({ out: z.string(), ok: z.literal(true), contentType: z.string(), dataBase64: z.string() }),
    z.object({ out: z.string(), ok: z.literal(false), detail: z.string() }),
  ])),
});
const storeReply = z.object({ summary: z.string() });

type Wire = { path: string; encoding: 'utf8' | 'base64'; content: string };

/** The base theme as a client would send it: text as UTF-8 and one picture as base64. */
async function baseFiles(): Promise<Wire[]> {
  const out: Wire[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      // `presets/` is the platform's data about the theme, never a file of a store's theme.
      if (entry.isDirectory() && relative(BASE_DIR, full) === 'presets') continue;
      if (entry.isDirectory()) await walk(full);
      else out.push({ path: relative(BASE_DIR, full).split('\\').join('/'), encoding: 'utf8', content: await readFile(full, 'utf8') });
    }
  }
  await walk(BASE_DIR);
  return out;
}

let pool: RenderPool;
let h: ToolsHarness;

beforeAll(async () => {
  pool = createRenderPool({ size: 2 });
  await pool.ready();
  const gate: GateRunner = (input) => runGate(input, createGateDeps({ renderer: pool, browser: advisoryBrowser }));
  const store = createStorefrontStoreReader({
    openStore: (storeId) => openPostgresStorefrontWith({ database: h.td.name }, storeId, 'ar'),
    openSample: () => openStorefrontData({ kind: 'sample' }, 'ar'),
    hasProfile: (storeId) => createPostgresStoreFacts(h.td.db).hasProfile(storeId),
    contentTypes: (storeId) => createPostgresStoreFacts(h.td.db).contentTypes(storeId),
    sampleContentTypes: Object.keys(CONTENT_SEEDS),
  });
  h = await createToolsHarness({ gate, store });
}, 120_000);
afterAll(async () => {
  await h.close();
  await pool.close();
});

describe('check_theme', () => {
  it('passes the base theme and says nothing of b7 or b8, which the door never runs', async () => {
    const job = await h.newJob();
    const res = await h.call('check_theme', job.token, { files: await baseFiles() });
    expect(res.status).toBe(200);
    expect(checkReply.parse(res.json)).toEqual({ passed: true, problems: [] });
  }, 120_000);

  it('returns the gate problems in English with code and file, from b1 to b6 only', async () => {
    const job = await h.newJob();
    const files = (await baseFiles()).map((f) => (f.path === 'layout/theme.liquid' ? { ...f, content: `{% include 'x' %}${f.content}` } : f));
    const res = await h.call('check_theme', job.token, { files });
    const body = checkReply.parse(res.json);
    expect(res.status).toBe(200);
    expect(body.passed).toBe(false);
    expect(body.problems.length).toBeGreaterThan(0);
    expect(body.problems.every((p) => /^(b[1-6]|gate\.skipped)/u.test(p.code))).toBe(true);
    expect(body.problems.some((p) => p.file === 'layout/theme.liquid')).toBe(true);
    for (const p of body.problems) expect(p.message).not.toMatch(/[؀-ۿ]/u);
  }, 120_000);

  it('turns a path that leaves the theme into a problem, and runs nothing for it', async () => {
    const job = await h.newJob();
    const res = await h.call('check_theme', job.token, { files: [{ path: '../../etc/passwd', encoding: 'utf8', content: 'x' }, { path: 'assets/a.png', encoding: 'utf8', content: 'not base64 binary' }] });
    const body = checkReply.parse(res.json);
    expect(res.status).toBe(200);
    expect(body.passed).toBe(false);
    expect(body.problems.map((p) => p.code)).toContain('door.bad_path');
  });
});

describe('read_store', () => {
  it('reads the sample store, and says so, when the job store has no data', async () => {
    const job = await h.newJob();
    const res = await h.call('read_store', job.token, {});
    expect(res.status).toBe(200);
    const { summary } = storeReply.parse(res.json);
    expect(summary).toContain('sample');
    expect(summary).toContain('عطور الدوحة');
    expect(summary).toContain('perfumes');
    expect(summary).toContain('branches');
  });

  it('reads the job store: its name, currency, published products, collections and content types, and no drafts', async () => {
    const job = await h.newJob();
    await h.td.admin.query(
      `INSERT INTO store_profile (store_id, name_ar, name_en, currency, locales, primary_locale) VALUES ($1, 'قهوة الصباح', 'Morning Coffee', 'KWD', ARRAY['ar','en'], 'ar')`,
      [job.storeId],
    );
    const bean = await seedProduct(h.td, job.storeId, { handle: 'house-blend', titleAr: 'توليفة البيت', variants: [{ price: 2500 }] });
    await seedProduct(h.td, job.storeId, { handle: 'secret-draft', status: 'draft', titleAr: 'مسودة سرية' });
    await seedCollection(h.td, job.storeId, { handle: 'beans', titleAr: 'حبوب', productIds: [bean.id] });
    await seedContentType(h.td, job.storeId, 'roasters');
    const res = await h.call('read_store', job.token, {});
    const { summary } = storeReply.parse(res.json);
    expect(summary).not.toContain('sample');
    for (const part of ['قهوة الصباح', 'KWD', 'house-blend', 'توليفة البيت', 'beans', 'roasters']) expect(summary).toContain(part);
    expect(summary).not.toContain('secret-draft');
    expect(summary).not.toContain('مسودة سرية');
  });

  it('never shows another store its neighbour\'s data', async () => {
    const mine = await h.newJob();
    const other = await h.newJob();
    await h.td.admin.query(`INSERT INTO store_profile (store_id, name_ar, name_en, currency, locales, primary_locale) VALUES ($1, 'متجر الجار', 'Neighbour', 'KWD', ARRAY['ar'], 'ar')`, [other.storeId]);
    await seedProduct(h.td, other.storeId, { handle: 'neighbour-only' });
    const { summary } = storeReply.parse((await h.call('read_store', mine.token, {})).json);
    expect(summary).not.toContain('neighbour-only');
    expect(summary).not.toContain('متجر الجار');
  });
});

describe('generate_images', () => {
  it('returns each picture as a base64 PNG or JPEG the wire shape describes, and settles its cost in the ledger', async () => {
    const job = await h.newJob();
    const res = await h.call('generate_images', job.token, {
      images: [
        { prompt: 'a cup of coffee on a wooden table', out: 'assets/hero.png', shape: 'wide' },
        { prompt: 'roasted beans in a sack', out: 'assets/beans.jpg', shape: 'square' },
      ],
    });
    expect(res.status).toBe(200);
    const body = imagesReply.parse(res.json);
    expect(body.results.map((r) => [r.out, r.ok])).toEqual([['assets/hero.png', true], ['assets/beans.jpg', true]]);
    const [hero, beans] = body.results;
    if (hero?.ok !== true || beans?.ok !== true) throw new Error('expected two pictures');
    expect(hero.contentType).toBe('image/png');
    expect(Buffer.from(hero.dataBase64, 'base64').subarray(0, 8)).toEqual(Buffer.from(pngBytes().subarray(0, 8)));
    expect(beans.contentType).toBe('image/jpeg');
    expect(await h.ledger(job.storeId)).toMatchObject([
      { kind: 'image', status: 'settled', cost: '3000', job_id: job.jobId },
      { kind: 'image', status: 'settled', cost: '3000', job_id: job.jobId },
    ]);
  });

  it('defaults a missing shape to square, as the client does', async () => {
    const job = await h.newJob();
    h.provider.calls.length = 0;
    await h.call('generate_images', job.token, { images: [{ prompt: 'a lamp', out: 'assets/lamp.jpg' }] });
    expect(h.provider.calls.map((c) => c.shape)).toEqual(['square']);
  });
});

describe('the audit trail', () => {
  it('has one line per call with the job, the store, the tool and the outcome, and no file contents', async () => {
    const job = await h.newJob();
    const before = h.audit.length;
    await h.call('check_theme', job.token, { files: [{ path: 'layout/theme.liquid', encoding: 'utf8', content: 'TOP-SECRET-THEME-BODY' }] });
    await h.call('generate_images', job.token, { images: [{ prompt: 'SECRET prompt text', out: 'assets/a.png', shape: 'square' }] });
    const mine = h.audit.slice(before);
    expect(mine.map((e) => [e.tool, e.outcome, e.jobId, e.storeId])).toEqual([
      ['check_theme', 'ok', job.jobId, job.storeId],
      ['generate_images', 'ok', job.jobId, job.storeId],
    ]);
    const text = h.lines.slice(before).join('\n');
    expect(text).not.toContain('TOP-SECRET-THEME-BODY');
    expect(text).not.toContain('SECRET prompt text');
    expect(text).not.toContain(job.token);
  }, 120_000);
});
