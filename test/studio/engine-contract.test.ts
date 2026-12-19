// BLD-9: ONE contract suite, run against BOTH engines: the scripted fake and the
// real harness (DeepSeek, `@deepseek-ai/dsh@0.1.7-rc.2`) in the real workshop
// image, its model replaced by a local OpenAI-compatible server standing in for
// the relay. If this suite passes for the fake and fails for the real engine,
// the fake lies; if it passes for both, everything built on the fake stands on
// something true. A bump of the pinned package is allowed only with this suite
// green against the real image.
//
// What the real half proves, and what it cannot: it proves launch, the overlay's
// routing (url, job token, model id), a turn of tool calls writing a real file, a
// question becoming the question outcome, a provider failure becoming `failed`
// with cause `provider`, and a stop that ends within 20 seconds. It cannot prove
// that a real model builds a good theme; that is the real-model runs (BLD-1 and
// BLD-13).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BuildEngine, EngineDoors, EngineEvent, EngineOutcome } from '../../src/modules/studio/domain/engine.ts';
import type { Workshop } from '../../src/modules/studio/domain/workshop.ts';
import { createDshBuildEngine } from '../../src/modules/studio/infra/engine/engine.ts';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { engineInput } from '../support/engine-input.ts';
import { REAL_THEME_ROOT, RealEngineRig, turns } from '../support/real-engine-rig.ts';
import { THEME_CONTRACT_VIEW } from '../support/theme-contract.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';

const FILE = 'sections/contract.liquid';
const CONTENT = '<h1>{{ shop.name }}</h1>\n';
const QUESTION = { text: 'أي لون تفضّل للمتجر؟', options: ['ذهبي', 'فضي'] };

type Scenario = 'writes' | 'asks' | 'provider_fails' | 'hangs';

interface Prepared {
  readonly engine: BuildEngine;
  readonly workshop: Workshop;
  readonly themeRoot: string;
}

interface Harness {
  readonly name: string;
  setup(): Promise<void>;
  teardown(): Promise<void>;
  /** A workshop and an engine that will behave as the scenario says. */
  prepare(scenario: Scenario): Promise<Prepared>;
  /** Resolves once the engine is mid-work: its model or script is in flight, so a stop now interrupts something. */
  working(prepared: Prepared): Promise<void>;
  /** An engine and a workshop that cannot work: the run must still return, not throw. */
  broken(): Promise<Prepared>;
}

const fakeHarness: Harness = {
  name: 'fake engine',
  setup: () => Promise.resolve(),
  teardown: () => Promise.resolve(),
  prepare(scenario) {
    const script = {
      writes: [{ do: 'write', path: FILE, content: CONTENT }, { do: 'finish', summary: 'بنيتُ القسم' }],
      asks: [{ do: 'ask', ...QUESTION }],
      provider_fails: [{ do: 'fail', cause: 'provider', retryable: true, message: 'مشكلة مؤقتة عند المزوّد' }],
      hangs: [{ do: 'wait', ms: 600_000 }],
    } as const;
    return Promise.resolve({ engine: createFakeBuildEngine(script[scenario]), workshop: new ScriptedWorkshop(), themeRoot: '/workspace/theme' });
  },
  working: () => new Promise((resolve) => { setTimeout(resolve, 50); }),
  broken() {
    const workshop = new ScriptedWorkshop();
    workshop.writeFile = () => Promise.reject(new Error('the workshop is gone'));
    workshop.exec = () => Promise.reject(new Error('the workshop is gone'));
    return Promise.resolve({ engine: createFakeBuildEngine([{ do: 'write', path: FILE, content: CONTENT }]), workshop, themeRoot: '/workspace/theme' });
  },
};

let rig: RealEngineRig | undefined;
const realRig = (): RealEngineRig => {
  if (rig === undefined) throw new Error('the real rig is not started');
  return rig;
};

const realHarness: Harness = {
  name: 'real engine (dsh in the real image)',
  async setup() {
    rig = await RealEngineRig.start();
  },
  async teardown() {
    await rig?.stop();
  },
  async prepare(scenario) {
    const { model } = realRig();
    const writeCall = { name: 'write', arguments: { file_path: `${REAL_THEME_ROOT}/${FILE}`, content: CONTENT } };
    const askCall = { name: 'ask_user_question', arguments: { questions: [{ id: 'q1', question: QUESTION.text, options: QUESTION.options.map((label) => ({ label })) }] } };
    model.script = {
      writes: turns({ kind: 'tools', calls: [writeCall] }, { kind: 'text', text: 'بنيتُ القسم الرئيسي.' }),
      asks: turns({ kind: 'tools', calls: [askCall] }),
      provider_fails: turns({ kind: 'error', status: 400, message: 'field not allowed' }),
      hangs: turns({ kind: 'hang' }),
    }[scenario];
    return { engine: createDshBuildEngine({ contract: THEME_CONTRACT_VIEW, cancelGraceMs: 3_000 }), workshop: await realRig().workshop(), themeRoot: REAL_THEME_ROOT };
  },
  async working() {
    // dsh takes seconds to boot; a stop that comes before the model is asked would only test the launch.
    const { model } = realRig();
    const until = Date.now() + 90_000;
    while (model.chats().filter((one) => Array.isArray(one.body['tools'])).length === 0) {
      if (Date.now() > until) throw new Error('the engine never asked the model');
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  },
  async broken() {
    const workshop = await realRig().workshop();
    await workshop.kill();
    return { engine: createDshBuildEngine({ contract: THEME_CONTRACT_VIEW }), workshop, themeRoot: REAL_THEME_ROOT };
  },
};

/** The doors a run is given: the real rig's, or the test defaults for the fake. */
function realDoorsOr(prepared: Prepared): EngineDoors {
  return prepared.themeRoot === REAL_THEME_ROOT ? realRig().doors() : engineInput(prepared.workshop).input.doors;
}

const text = async (workshop: Workshop, path: string): Promise<string> => new TextDecoder().decode(await workshop.readFile(path, 1_000_000));

describe.each([fakeHarness, realHarness])('build engine contract: $name', (harness) => {
  beforeAll(async () => { await harness.setup(); }, 120_000);
  afterAll(async () => { await harness.teardown(); }, 120_000);

  async function run(scenario: Scenario, stopWhenWorking = false): Promise<{ outcome: EngineOutcome; events: EngineEvent[]; prepared: Prepared; msAfterStop: number }> {
    const prepared = await harness.prepare(scenario);
    const { input, events, controller } = engineInput(prepared.workshop, { themeRoot: prepared.themeRoot, doors: realDoorsOr(prepared) });
    let stoppedAt = 0;
    const running = prepared.engine.run(input);
    if (stopWhenWorking) {
      await harness.working(prepared);
      stoppedAt = Date.now();
      controller.abort();
    }
    const outcome = await running;
    return { outcome, events, prepared, msAfterStop: stoppedAt === 0 ? 0 : Date.now() - stoppedAt };
  }

  it('is named', async () => {
    expect((await harness.prepare('writes')).engine.name.length).toBeGreaterThan(0);
  }, 120_000);

  it('writes the theme file into the workshop and finishes with a summary', async () => {
    const { outcome, events, prepared } = await run('writes');
    expect(outcome.kind).toBe('finished');
    if (outcome.kind === 'finished') expect(outcome.summary.length).toBeGreaterThan(0);
    expect(await text(prepared.workshop, `${prepared.themeRoot}/${FILE}`)).toBe(CONTENT);
    expect(events).toContainEqual({ kind: 'file_changed', path: FILE });
  }, 120_000);

  it('turns a question for the merchant into the question outcome, with its options', async () => {
    const { outcome } = await run('asks');
    expect(outcome).toEqual({ kind: 'question', question: QUESTION });
  }, 120_000);

  it('turns a provider failure into failed with cause provider and a message', async () => {
    const { outcome } = await run('provider_fails');
    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') {
      expect(outcome.cause).toBe('provider');
      expect(outcome.message.length).toBeGreaterThan(0);
    }
  }, 120_000);

  it('stops within 20 seconds of the signal while working, as cancelled and not retryable', async () => {
    const { outcome, msAfterStop } = await run('hangs', true);
    expect(outcome).toMatchObject({ kind: 'failed', cause: 'cancelled', retryable: false });
    expect(msAfterStop).toBeLessThan(20_000);
  }, 120_000);

  it('does no work when the signal fired before it started', async () => {
    const prepared = await harness.prepare('writes');
    const { input, controller } = engineInput(prepared.workshop, { themeRoot: prepared.themeRoot, doors: realDoorsOr(prepared) });
    controller.abort();
    const outcome = await prepared.engine.run(input);
    expect(outcome).toMatchObject({ kind: 'failed', cause: 'cancelled' });
    await expect(prepared.workshop.readFile(`${prepared.themeRoot}/${FILE}`, 1_000)).rejects.toThrow();
  }, 120_000);

  it('never throws for a workshop that cannot work: it returns failed', async () => {
    const prepared = await harness.broken();
    const { input } = engineInput(prepared.workshop, { themeRoot: prepared.themeRoot, doors: realDoorsOr(prepared) });
    const outcome = await prepared.engine.run(input);
    expect(outcome.kind).toBe('failed');
    if (outcome.kind === 'failed') expect(outcome.message.length).toBeGreaterThan(0);
  }, 120_000);
});
