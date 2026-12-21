// The extraction workshop on E2B (spec §12.5, §5.4), against the local fake of the E2B SDK: the same
// contract as the Docker one (extract-network.test.ts, extract-limits.test.ts), and the wall that is
// specific to a sandbox: no internet at all, no public traffic, no key and no door in it, and a janitor
// that removes only the extraction sandboxes of its own owner.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createE2bExtractWorkshopFactory, E2B_EXTRACT_METADATA } from '../../src/modules/studio/infra/extract/index.ts';
import type { ExtractWorkshop } from '../../src/modules/studio/infra/extract/index.ts';
import { createE2bWorkshopProvider } from '../../src/modules/studio/infra/workshop/e2b/provider.ts';
import { FakeE2b } from '../support/fake-e2b.ts';

const root = mkdtempSync(join(tmpdir(), 'arabfy-fake-e2b-extract-'));
const workDir = join(root, 'work');
const sdk = new FakeE2b();
const made: ExtractWorkshop[] = [];

const factory = (owner = 'extract-test', extra: { maxOutputBytes?: number } = {}) => createE2bExtractWorkshopFactory({ sdk, template: 'tpl-extract', owner, workDir, graceMs: 2000, ...extra });
const create = async (owner?: string): Promise<ExtractWorkshop> => {
  const workshop = await factory(owner).create();
  made.push(workshop);
  return workshop;
};

afterEach(async () => {
  await Promise.all(made.splice(0).map((w) => w.kill()));
});
afterAll(async () => {
  await sdk.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe('the wall of an extraction sandbox', () => {
  it('has no internet, no public traffic, the extraction template, and no environment but a home', async () => {
    sdk.created.length = 0;
    await create();
    const [options] = sdk.created;
    expect(options?.internet).toBe(false);
    expect(options?.publicTraffic).toBe(false);
    expect(options?.template).toBe('tpl-extract');
    expect(options?.env).toEqual({ HOME: workDir, TMPDIR: '/tmp' });
    expect(options?.metadata).toEqual({ arabfy_extract: 'true', arabfy_owner: 'extract-test' });
    expect(options?.lifetimeMs).toBe(10 * 60_000);
  });

  it('offers the platform no door: nothing to call back, no address to reach, no headers', async () => {
    const workshop = await create();
    expect(workshop).not.toHaveProperty('doors');
    expect(workshop).not.toHaveProperty('urlFor');
    expect(workshop).not.toHaveProperty('platformAddress');
  });
});

describe('the contract of an extraction workshop', () => {
  it('copies a file in, runs a program on it with a wall-time limit, and reads the result with a byte limit', async () => {
    const workshop = await create();
    await workshop.writeFile(`${workDir}/input.bin`, Uint8Array.from([1, 2, 3, 4]));
    const done = await workshop.exec(['sh', '-c', `wc -c < ${workDir}/input.bin > ${workDir}/result.json`], { timeoutMs: 5000 });
    expect(done.exitCode).toBe(0);
    expect(new TextDecoder().decode(await workshop.readFile(`${workDir}/result.json`, 100)).trim()).toBe('4');
    await expect(workshop.readFile(`${workDir}/input.bin`, 3)).rejects.toThrow(/larger than 3/u);
    const slow = await workshop.exec(['sh', '-c', 'sleep 30'], { timeoutMs: 400 });
    expect(slow.exitCode).toBeUndefined();
  });

  it('keeps files directly in the work directory', async () => {
    const workshop = await create();
    await expect(workshop.writeFile(`${workDir}/sub/input.bin`, new Uint8Array(1))).rejects.toThrow(/directly in/u);
    await expect(workshop.writeFile('/etc/passwd', new Uint8Array(1))).rejects.toThrow(/directly in/u);
    await expect(workshop.readFile(`${workDir}/../x`, 1)).rejects.toThrow(/directly in/u);
  });

  it('kills idempotently, and a killed workshop answers nothing', async () => {
    const workshop = await create();
    await workshop.kill();
    await workshop.kill();
    expect(sdk.boxes.get(workshop.id)?.alive).toBe(false);
    await expect(workshop.exec(['true'])).rejects.toThrow(/killed/u);
  });
});

describe('the extraction janitor', () => {
  it('removes this owner’s extraction sandboxes only: not another owner’s, not a build workshop’s', async () => {
    const mine = await create('janitor-x');
    const theirs = await create('janitor-y');
    const build = await createE2bWorkshopProvider({ sdk, template: 't', publicBaseUrl: 'https://arabfy.example', owner: 'janitor-x', workDir }).create({ jobId: 'j', storeId: 's', env: {} });
    expect(await factory('janitor-x').sweep()).toBe(1);
    expect(sdk.boxes.get(mine.id)?.alive).toBe(false);
    expect(sdk.boxes.get(theirs.id)?.alive).toBe(true);
    expect(sdk.boxes.get(build.id)?.alive).toBe(true);
    expect(sdk.box(build.id).options.metadata[E2B_EXTRACT_METADATA]).toBeUndefined();
    await build.kill();
  });
});
