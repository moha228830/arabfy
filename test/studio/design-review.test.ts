// DSN-9 (spec 11.8): a build or edit job that changed the theme does not reach the gate before the model has looked at
// it. If the engine ended without a look after its last change it is sent back ONCE, with the review instruction, and
// then the job goes to the gate whatever happened. "Looked" is the server's record (the fingerprint of the theme the
// last look saw), compared with the theme pulled from the workshop: a change after the look, by any means, counts.
// Real Postgres, real Docker workshop, real gate; the engine is scripted, and its `look` step does what the door does:
// it records the fingerprint of the theme in the workshop.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LIMITS, REQUIRED_TEMPLATES, THEME_FOLDERS } from '../../src/modules/themes/index.ts';
import { MAX_LOOKS_PER_JOB } from '../../src/modules/studio/domain/tools.ts';
import type { EngineRunInput } from '../../src/modules/studio/domain/engine.ts';
import type { LookLedger } from '../../src/modules/studio/application/tools/index.ts';
import { themeFingerprint } from '../../src/modules/studio/application/tools/index.ts';
import { pullTheme } from '../../src/modules/studio/application/pull/pull-theme.ts';
import { createFakeBuildEngine, type FakeStep } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import type { Workshop } from '../../src/modules/studio/domain/workshop.ts';
import { BASE_THEME_DIR, createRunnerKit, type RunnerKit } from './runner-kit.ts';
import { rawJob } from './jobs-kit.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

const PULL = { folders: THEME_FOLDERS, limits: LIMITS, requiredTemplates: REQUIRED_TEMPLATES };

interface Looks {
  readonly ledger: LookLedger;
  readonly look: (input: EngineRunInput) => Promise<void>;
  readonly seen: string[];
  count: number;
  unavailable: boolean;
}

/** The ledger a door would keep, in memory: what each look saw, in order. */
function looksLedger(): Looks {
  const seen: string[] = [];
  const state: Looks = {
    seen,
    count: 0,
    unavailable: false,
    ledger: { state: () => Promise.resolve({ count: state.count, lastFingerprint: seen.at(-1), unavailable: state.unavailable }) },
    look: async (input) => {
      const pulled = await pullTheme(input.workshop, input.themeRoot, PULL);
      seen.push(themeFingerprint({ files: pulled.files, binaryContents: pulled.binaryContents }));
      state.count += 1;
    },
  };
  return state;
}

const hero = (): Promise<string> => readFile(join(BASE_THEME_DIR, 'sections/hero.liquid'), 'utf8');
const edit = async (note: string): Promise<FakeStep> => ({ do: 'write', path: 'sections/hero.liquid', content: `${await hero()}\n<!-- ${note} -->\n` });

async function run(script: (input: EngineRunInput, run: number) => readonly FakeStep[], over: { looks?: LookLedger; canLook?: (workshop: Workshop) => Promise<boolean>; look?: (input: EngineRunInput) => Promise<void>; kind?: 'build' | 'edit'; request?: string } = {}) {
  const storeId = await kit.store('review');
  const engine = createFakeBuildEngine(script, over.look === undefined ? {} : { look: over.look });
  const runner = kit.runner(engine, over.looks === undefined ? {} : { looks: over.looks, canLook: over.canLook ?? (() => Promise.resolve(true)) });
  const { job } = await kit.claimed(storeId, over.request ?? 'ابنِ متجر قهوة', over.kind ?? 'build');
  const result = await runner.run({ storeId, jobId: job.id });
  const events = await kit.jobs.events({ storeId, jobId: job.id });
  return { engine, result, storeId, job, events, steps: events.filter((e) => e.kind === 'step').map((e) => String(e.payload['text'])) };
}

describe('DSN-9: the design review', () => {
  it('sends a build that changed the theme and never looked back once, with the review instruction and the merchant\'s own words, then gates it', async () => {
    const looks = looksLedger();
    const note = await edit('no look');
    const { engine, result, steps } = await run(
      (_input, n) => (n === 0 ? [note, { do: 'finish', summary: 'first pass' }] : [{ do: 'look' }, { do: 'finish', summary: 'reviewed' }]),
      { looks: looks.ledger, look: looks.look, request: 'ابنِ متجر قهوة' },
    );

    expect(engine.runs.map((one) => one.mode)).toEqual(['build', 'review']);
    expect(engine.runs[1]?.instructions).toContain('look_at_pages');
    expect(engine.runs[1]?.instructions).toContain('نقاط المراجعة');
    expect(engine.runs[1]?.instructions).toContain('ابنِ متجر قهوة');
    expect(result.outcome).toBe('succeeded');
    expect(steps).toContain('design review');
    expect(kit.gated.at(-1)?.result.passed).toBe(true);
  });

  it('does not send back a build that looked after its last change', async () => {
    const looks = looksLedger();
    const note = await edit('looked');
    const { engine, result } = await run(() => [note, { do: 'look' }, { do: 'finish', summary: 'done' }], { looks: looks.ledger, look: looks.look });
    expect(engine.runs.map((one) => one.mode)).toEqual(['build']);
    expect(result.outcome).toBe('succeeded');
  });

  it('sends back an edit that changed the theme after its last look', async () => {
    const looks = looksLedger();
    const first = await edit('first');
    const second = await edit('second');
    const { engine } = await run(
      (_input, n) => (n === 0 ? [first, { do: 'look' }, second, { do: 'finish', summary: 'changed after the look' }] : [{ do: 'look' }, { do: 'finish', summary: 'ok' }]),
      { looks: looks.ledger, look: looks.look, kind: 'edit', request: 'كبّر الصور' },
    );
    expect(engine.runs.map((one) => one.mode)).toEqual(['edit', 'review']);
  });

  it('sends back only once: a review that does not look either goes to the gate', async () => {
    const looks = looksLedger();
    const note = await edit('never looks');
    const { engine, result } = await run((_input, n) => (n === 0 ? [note, { do: 'finish', summary: 'a' }] : [{ do: 'finish', summary: 'still no look' }]), { looks: looks.ledger, look: looks.look });
    expect(engine.runs.map((one) => one.mode)).toEqual(['build', 'review']);
    expect(result.outcome).toBe('succeeded');
  });

  it('goes to the gate when the review stretch fails, with the theme the first stretch made', async () => {
    const looks = looksLedger();
    const note = await edit('survives a failed review');
    const { engine, result, storeId, job } = await run(
      (_input, n) => (n === 0 ? [note, { do: 'finish', summary: 'a' }] : [{ do: 'fail', cause: 'engine', retryable: false, message: 'the harness broke' }]),
      { looks: looks.ledger, look: looks.look },
    );
    expect(engine.runs.map((one) => one.mode)).toEqual(['build', 'review']);
    expect(result.outcome).toBe('succeeded');
    expect((await rawJob(kit.h, storeId, job.id)).state).toBe('succeeded');
  });

  it('does not review a job that ran out of budget: it follows the salvage path, judging what it made', async () => {
    const looks = looksLedger();
    const note = await edit('budget');
    const { engine, result } = await run(() => [note, { do: 'fail', cause: 'provider', retryable: false, message: 'job cost cap reached' }], { looks: looks.ledger, look: looks.look });
    expect(engine.runs.map((one) => one.mode)).toEqual(['build']);
    expect(result.outcome).toBe('succeeded');
  });

  it('does not review a job that changed no theme file, nor one that has no looks left to take', async () => {
    const looks = looksLedger();
    const noChange = await run(() => [{ do: 'finish', summary: 'nothing' }], { looks: looks.ledger, look: looks.look });
    expect(noChange.engine.runs.map((one) => one.mode)).toEqual(['build']);
    expect(noChange.result.outcome).toBe('failed');

    const spent = looksLedger();
    spent.count = MAX_LOOKS_PER_JOB;
    const note = await edit('no looks left');
    const out = await run(() => [note, { do: 'finish', summary: 'a' }], { looks: spent.ledger, look: spent.look });
    expect(out.engine.runs.map((one) => one.mode)).toEqual(['build']);
    expect(out.result.outcome).toBe('succeeded');
  });

  it('does not send a job back to look when the workshop\'s tool client does not offer the tool (an image built before it)', async () => {
    const looks = looksLedger();
    const note = await edit('old image');
    const { engine, result } = await run(() => [note, { do: 'finish', summary: 'a' }], { looks: looks.ledger, look: looks.look, canLook: () => Promise.resolve(false) });
    expect(engine.runs.map((one) => one.mode)).toEqual(['build']);
    expect(result.outcome).toBe('succeeded');
  });

  it('does send it back when the workshop offers the tool', async () => {
    const looks = looksLedger();
    const note = await edit('new image');
    const { engine } = await run((_input, n) => (n === 0 ? [note, { do: 'finish', summary: 'a' }] : [{ do: 'look' }, { do: 'finish', summary: 'b' }]), { looks: looks.ledger, look: looks.look, canLook: () => Promise.resolve(true) });
    expect(engine.runs.map((one) => one.mode)).toEqual(['build', 'review']);
  });

  it('does not send a job back to look once the looker reported itself unavailable to it', async () => {
    const looks = looksLedger();
    looks.unavailable = true;
    const note = await edit('browser down');
    const { engine, result } = await run(() => [note, { do: 'finish', summary: 'a' }], { looks: looks.ledger, look: looks.look });
    expect(engine.runs.map((one) => one.mode)).toEqual(['build']);
    expect(result.outcome).toBe('succeeded');
  });

  it('is not asked for at all when no look ledger is wired: the job runs as it always did', async () => {
    const note = await edit('no ledger');
    const { engine, result } = await run(() => [note, { do: 'finish', summary: 'a' }]);
    expect(engine.runs.map((one) => one.mode)).toEqual(['build']);
    expect(result.outcome).toBe('succeeded');
  });
});
