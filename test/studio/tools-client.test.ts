// End to end: the workshop's baked client (docker/workshop/arabfy-tools.mjs), the
// very file in the image, run as dsh runs it, against the REAL door: the real
// plugin, the real verifier and ledger on Postgres. It proves the plain-JavaScript
// client and the door's wire shapes agree, in both directions.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { GateRunner, StoreReader, StoreSnapshot } from '../../src/modules/studio/application/tools/index.ts';
import { pngBytes } from '../../src/modules/studio/infra/tools/fake-image-provider.ts';
import { GATE_CHECKS, type GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import { createToolsHarness, type ToolsHarness } from './support/tools-harness.ts';

const SCRIPT = fileURLToPath(new URL('../../docker/workshop/arabfy-tools.mjs', import.meta.url));
const reply = z.object({ id: z.number().nullable(), result: z.unknown().optional(), error: z.unknown().optional() });
const callResult = z.object({ content: z.array(z.object({ text: z.string() })), isError: z.boolean() });

class Client {
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer = '';
  private readonly waiting = new Map<number, (message: z.infer<typeof reply>) => void>();
  private nextId = 1;

  constructor(cwd: string, env: Record<string, string>) {
    this.child = spawn('node', [SCRIPT], { cwd, env: { PATH: process.env['PATH'] ?? '', ...env } });
    this.child.stdout.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      for (;;) {
        const at = this.buffer.indexOf('\n');
        if (at === -1) break;
        const message = reply.parse(JSON.parse(this.buffer.slice(0, at)));
        this.buffer = this.buffer.slice(at + 1);
        if (message.id === null) continue;
        this.waiting.get(message.id)?.(message);
        this.waiting.delete(message.id);
      }
    });
  }
  async call(name: string, args: unknown = {}): Promise<{ text: string; isError: boolean }> {
    const id = this.nextId++;
    const answer = await new Promise<z.infer<typeof reply>>((resolve) => {
      this.waiting.set(id, resolve);
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`);
    });
    const result = callResult.parse(answer.result);
    return { text: result.content.map((block) => block.text).join('\n'), isError: result.isError };
  }
  stop(): void {
    this.child.stdin.end();
    this.child.kill();
  }
}

const SNAPSHOT: StoreSnapshot = {
  source: 'store',
  name: 'قهوة الصباح',
  currency: 'KWD',
  locales: ['ar', 'en'],
  totalProducts: 1,
  products: [{ handle: 'house-blend', title: 'توليفة البيت', price: '2.500 KWD', available: true }],
  totalCollections: 0,
  collections: [],
  contentTypes: [],
};
const store: StoreReader = { read: () => Promise.resolve(SNAPSHOT), sample: () => Promise.resolve(SNAPSHOT) };

const FAILING: GateResult = {
  passed: false,
  contractVersion: 1,
  checks: GATE_CHECKS.map((id) => ({
    id,
    outcome: id === 'b3' || id === 'b7' ? 'fail' : 'pass',
    problems:
      id === 'b3'
        ? [{ code: 'b3.tag_not_allowed', file: 'layout/theme.liquid', message: { ar: 'وسم غير مسموح', en: 'The tag include is not allowed.' } }]
        : id === 'b7'
          ? [{ code: 'infra.browser_unavailable', file: undefined, message: { ar: 'x', en: 'no browser' } }]
          : [],
    ms: 1,
  })),
  ms: 1,
};

let h: ToolsHarness;
let verdict: GateResult = FAILING;
let seenFiles: string[] = [];
let dir: string;
let client: Client;
let job: { token: string; storeId: string; jobId: string };

const gate: GateRunner = (input) => {
  seenFiles = Object.keys(input.files).concat(Object.keys(input.binaries)).toSorted();
  return Promise.resolve(verdict);
};

beforeAll(async () => {
  h = await createToolsHarness({ gate, store, config: { maxImagesPerJob: 3 } });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'tools-client-'));
  job = await h.newJob();
  h.provider.reset();
  client = new Client(dir, { ARABFY_TOOLS_URL: h.toolsUrl, ARABFY_DOOR_TOKEN: job.token });
  verdict = FAILING;
  return async () => {
    client.stop();
    await rm(dir, { recursive: true, force: true });
  };
});

async function put(file: string, content: string | Uint8Array): Promise<void> {
  await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
  await writeFile(path.join(dir, file), content);
}

describe('the baked client against the real door', () => {
  it('check_theme: sends contract files (text as UTF-8, pictures as base64) and prints the door\'s problems, b1 to b6 only', async () => {
    await put('layout/theme.liquid', '{% include "x" %}');
    await put('assets/a.png', pngBytes());
    await put('notes.txt', 'outside the contract');
    const result = await client.call('check_theme');
    expect(result.isError).toBe(true);
    expect(result.text).toContain('✗ 1 مشكلة');
    expect(result.text).toContain('- b3.tag_not_allowed [layout/theme.liquid]: The tag include is not allowed.');
    expect(result.text).not.toContain('infra.browser_unavailable');
    expect(seenFiles).toEqual(['assets/a.png', 'layout/theme.liquid']);
  });

  it('check_theme: prints the tick when the door says the theme passed', async () => {
    verdict = { ...FAILING, passed: true, checks: GATE_CHECKS.map((id) => ({ id, outcome: 'pass', problems: [], ms: 1 })) };
    await put('layout/theme.liquid', 'x');
    const result = await client.call('check_theme');
    expect(result).toMatchObject({ isError: false });
    expect(result.text).toContain('✓');
  });

  it('generate_images: writes the picture bytes the door sent, and the ledger has the cost', async () => {
    const result = await client.call('generate_images', { images: [{ prompt: 'a cup of coffee', out: 'assets/hero.png', shape: 'wide' }] });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('assets/hero.png');
    expect([...(await readFile(path.join(dir, 'assets/hero.png'))).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(await h.ledger(job.storeId)).toMatchObject([{ kind: 'image', status: 'settled', cost: '3000' }]);
  });

  it('generate_images: a refused picture is reported by name, and its sisters are written', async () => {
    h.provider.script({ error: new Error('boom') });
    const result = await client.call('generate_images', { images: [{ prompt: 'one', out: 'assets/a.png' }, { prompt: 'two', out: 'assets/b.png' }] });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('تعذّرت assets/a.png');
    expect(result.text).toContain('كُتبت assets/b.png');
  });

  it('generate_images: the per-job cap reaches the model as a plain sentence', async () => {
    const images = [1, 2, 3, 4].map((n) => ({ prompt: `lamp ${String(n)}`, out: `assets/l${String(n)}.png` }));
    const result = await client.call('generate_images', { images });
    expect(result.text).toContain('limit of 3 images');
    expect(h.provider.calls).toHaveLength(3);
  });

  it('read_store: prints the summary', async () => {
    const result = await client.call('read_store');
    expect(result.isError).toBe(false);
    expect(result.text).toContain('قهوة الصباح');
    expect(result.text).toContain('house-blend');
  });

  it('a cancelled job: every tool says the door refused, and nothing was written', async () => {
    await h.jobs.cancel({ storeId: job.storeId, jobId: job.jobId });
    for (const name of ['check_theme', 'read_store'] as const) {
      const result = await client.call(name);
      expect(result.isError).toBe(true);
      expect(result.text).toContain('The tool door refused (401)');
    }
    const images = await client.call('generate_images', { images: [{ prompt: 'a', out: 'assets/x.png' }] });
    expect(images.text).toContain('refused (401)');
    expect(h.provider.calls).toHaveLength(0);
  });
});
