// BLD-1: from an Arabic description of a store, the job ends `succeeded` with a
// theme version that passed the real gate. A real model, through the real relay
// and OpenRouter, in a real workshop. Run by hand and before every release; it
// spends money, so without OPENROUTER_API_KEY (and a pinned ARABFY_E2E_MODEL) it
// skips and says why. It never prints the key.
//
//   OPENROUTER_API_KEY=... ARABFY_E2E_MODEL=<pinned version id> \
//     docker compose run --rm -e OPENROUTER_API_KEY -e ARABFY_E2E_MODEL dev pnpm vitest run test/studio/build.e2e.test.ts
//
// The gate's b7 and b8 need Chromium: run where it is installed next to the
// Docker socket, or set ARABFY_E2E_BROWSER=stub to stand them in (a weaker run).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rawJob } from './jobs-kit.ts';
import { e2eSkipReason, startE2eStack, type E2eStack } from './e2e-stack.ts';

const skip = e2eSkipReason();
if (skip !== undefined) console.warn(`SKIPPED build.e2e.test.ts: ${skip}`);

vi.setConfig({ testTimeout: 30 * 60_000, hookTimeout: 5 * 60_000 });

describe.skipIf(skip !== undefined)('BLD-1: an Arabic description becomes a theme that passed the gate', () => {
  let stack: E2eStack;
  beforeAll(async () => {
    stack = await startE2eStack();
  });
  afterAll(async () => {
    await stack.stop();
  });

  it('ends succeeded, with a passed version, published on the first build', async () => {
    const { kit, runner } = stack;
    const storeId = await kit.store('e2e-build');
    const { job } = await kit.claimed(storeId, 'متجر عطور فاخرة في الكويت: اللون الأساسي ذهبي، وأريد صفحة رئيسية فيها منتجات مميزة وقسم عن قصتنا.');
    const result = await runner.run({ storeId, jobId: job.id });

    const row = await rawJob(kit.h, storeId, job.id);
    expect(result.outcome, `job ended ${row.state} (${row.failure_reason ?? 'no reason'}); log: ${kit.logs.slice(-5).join(' | ')}`).toBe('succeeded');
    if (result.outcome !== 'succeeded') return;
    expect(row.state).toBe('succeeded');
    expect(row.result_theme_version_id).toBe(result.versionId);
    expect(result.published).toBe(true);
    const stored = await kit.h.td.admin.query<{ passed: string }>("SELECT gate_result ->> 'passed' AS passed FROM theme_versions WHERE store_id = $1 AND id = $2", [storeId, result.versionId]);
    expect(stored.rows[0]?.passed).toBe('true');
  });
});
