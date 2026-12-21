// The real E2B, once (spec §5.4): the shared workshop contract against a sandbox made from the
// owner's template, through the real SDK. It costs money and needs the owner's account, so it is
// skipped unless both E2B_API_KEY and ARABFY_E2B_SMOKE=1 are set, and the template names are given:
//
//   E2B_API_KEY=... ARABFY_E2B_SMOKE=1 E2B_WORKSHOP_TEMPLATE=... E2B_EXTRACT_TEMPLATE=... \
//     docker compose run --rm -e E2B_API_KEY -e ARABFY_E2B_SMOKE -e E2B_WORKSHOP_TEMPLATE -e E2B_EXTRACT_TEMPLATE dev \
//     npx vitest run test/studio/e2b-smoke.test.ts
//
// It runs the part of the contract that does not need the template's work directory to be writable
// by this machine's paths, and then the janitor, so it leaves nothing behind.
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createE2bExtractWorkshopFactory } from '../../src/modules/studio/infra/extract/index.ts';
import { createE2bWorkshopProvider } from '../../src/modules/studio/infra/workshop/e2b/provider.ts';
import { createRealE2bSdk } from '../../src/modules/studio/infra/workshop/e2b/sdk.ts';
import { describeWorkshopContract, type ContractSubject } from './workshop-contract.ts';
import type { Workshop } from '../../src/modules/studio/domain/workshop.ts';

const apiKey = process.env['E2B_API_KEY'];
const enabled = apiKey !== undefined && apiKey !== '' && process.env['ARABFY_E2B_SMOKE'] === '1';
const workshopTemplate = process.env['E2B_WORKSHOP_TEMPLATE'] ?? 'arabfy-workshop';
const extractTemplate = process.env['E2B_EXTRACT_TEMPLATE'] ?? 'arabfy-extract';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

function realSubject(owner: string): ContractSubject {
  const sdk = createRealE2bSdk({ apiKey: apiKey ?? '' });
  const provider = createE2bWorkshopProvider({ sdk, template: workshopTemplate, publicBaseUrl: 'https://arabfy.example', owner });
  const made: Workshop[] = [];
  const alive = new Set<string>();
  return {
    workDir: '/work',
    uid: '1001',
    urlPattern: /^https:\/\/8123-[a-z0-9]+\.e2b\.[a-z]+$/u,
    async create(over = {}) {
      const ws = await provider.create({ jobId: 'smoke', storeId: 'smoke', env: {}, ...over });
      made.push(ws);
      alive.add(ws.id);
      return ws;
    },
    async killAll() {
      await Promise.all(made.splice(0).map((w) => w.kill()));
    },
    sweep: (options) => provider.sweep(options),
    other: () => realSubject(`${owner}-other`),
    // E2B's listing lags a kill by a few seconds, so a killed sandbox is waited out (up to 20 s) before it counts
    // as still there. A live one is listed at once and stays, so this changes nothing for it but the wait.
    async exists(ws) {
      const listed = async (): Promise<boolean> => (await sdk.list({ arabfy_owner: owner })).some((box) => box.id === ws.id);
      for (let waited = 0; waited < 20_000; waited += 2_000) {
        if (!(await listed())) return false;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      return listed();
    },
  };
}

describe.skipIf(!enabled)('real E2B (needs E2B_API_KEY and ARABFY_E2B_SMOKE=1)', () => {
  const owner = `smoke-${Date.now().toString(36)}`;
  afterAll(async () => {
    const sdk = createRealE2bSdk({ apiKey: apiKey ?? '' });
    await createE2bWorkshopProvider({ sdk, template: workshopTemplate, publicBaseUrl: 'https://arabfy.example', owner }).sweep();
    await createE2bExtractWorkshopFactory({ sdk, template: extractTemplate, owner }).sweep();
  });

  describe('the workshop contract', () => {
    describeWorkshopContract(realSubject(owner));
  });

  it('an extraction sandbox has no internet', async () => {
    const workshop = await createE2bExtractWorkshopFactory({ sdk: createRealE2bSdk({ apiKey: apiKey ?? '' }), template: extractTemplate, owner }).create();
    try {
      const out = await workshop.exec(['sh', '-c', 'python3 -c "import urllib.request;urllib.request.urlopen(\'https://example.com\', timeout=8)" && echo reached || echo blocked'], { timeoutMs: 30_000 });
      expect(out.stdout.trim()).toBe('blocked');
    } finally {
      await workshop.kill();
    }
  });
});

describe.skipIf(enabled)('real E2B is not asked in an ordinary run', () => {
  it('stays off without E2B_API_KEY and ARABFY_E2B_SMOKE=1', () => {
    expect(enabled).toBe(false);
  });
});
