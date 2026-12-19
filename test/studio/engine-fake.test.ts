// The scripted build engine other tests stand on (spec 12.4, BLD-9): it writes
// files into a workshop, can ask a question, can fail as provider or engine,
// and honours the signal. The same behaviours are also held by the contract
// suite (engine-contract.test.ts), which runs against the real engine too.
import { describe, expect, it } from 'vitest';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { engineInput, THEME_ROOT } from '../support/engine-input.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';

describe('createFakeBuildEngine', () => {
  it('writes scripted files under the theme root and finishes with its summary', async () => {
    const workshop = new ScriptedWorkshop();
    const engine = createFakeBuildEngine([
      { do: 'write', path: 'sections/hero.liquid', content: '<h1>{{ shop.name }}</h1>' },
      { do: 'finish', summary: 'بنيتُ القسم الرئيسي' },
    ]);
    const { input, events } = engineInput(workshop);

    const outcome = await engine.run(input);

    expect(outcome).toEqual({ kind: 'finished', summary: 'بنيتُ القسم الرئيسي' });
    expect(workshop.text(`${THEME_ROOT}/sections/hero.liquid`)).toBe('<h1>{{ shop.name }}</h1>');
    expect(events).toContainEqual({ kind: 'file_changed', path: 'sections/hero.liquid' });
  });

  it('finishes by itself when the script ends without saying how', async () => {
    const engine = createFakeBuildEngine([]);
    const outcome = await engine.run(engineInput(new ScriptedWorkshop()).input);
    expect(outcome.kind).toBe('finished');
  });

  it('reports steps and tool calls as events, in order', async () => {
    const engine = createFakeBuildEngine([
      { do: 'say', text: 'أقرأ المتجر' },
      { do: 'tool', name: 'read_store' },
      { do: 'finish', summary: 'ok' },
    ]);
    const { input, events } = engineInput(new ScriptedWorkshop());
    await engine.run(input);
    expect(events).toEqual([
      { kind: 'step', text: 'أقرأ المتجر' },
      { kind: 'tool', name: 'read_store' },
    ]);
  });

  it('asks a question and stops there: nothing after it runs', async () => {
    const workshop = new ScriptedWorkshop();
    const engine = createFakeBuildEngine([
      { do: 'ask', text: 'أي لون تفضّل؟', options: ['ذهبي', 'فضي'] },
      { do: 'write', path: 'sections/never.liquid', content: 'x' },
    ]);
    const outcome = await engine.run(engineInput(workshop).input);
    expect(outcome).toEqual({ kind: 'question', question: { text: 'أي لون تفضّل؟', options: ['ذهبي', 'فضي'] } });
    expect(workshop.files.size).toBe(0);
  });

  it('can fail as the provider and as the engine, with the retryability it was given', async () => {
    const provider = createFakeBuildEngine([{ do: 'fail', cause: 'provider', retryable: true, message: 'مشكلة مؤقتة عند المزوّد' }]);
    expect(await provider.run(engineInput(new ScriptedWorkshop()).input)).toEqual({
      kind: 'failed', cause: 'provider', retryable: true, message: 'مشكلة مؤقتة عند المزوّد',
    });
    const broken = createFakeBuildEngine([{ do: 'fail', cause: 'engine', retryable: false, message: 'harness exited' }]);
    expect(await broken.run(engineInput(new ScriptedWorkshop()).input)).toMatchObject({ kind: 'failed', cause: 'engine', retryable: false });
  });

  it('stops promptly when the signal fires during a wait, as cancelled', async () => {
    const engine = createFakeBuildEngine([{ do: 'wait', ms: 60_000 }, { do: 'finish', summary: 'late' }]);
    const { input, controller } = engineInput(new ScriptedWorkshop());
    const running = engine.run(input);
    setTimeout(() => { controller.abort(); }, 10);
    const began = Date.now();
    const outcome = await running;
    expect(outcome).toMatchObject({ kind: 'failed', cause: 'cancelled', retryable: false });
    expect(Date.now() - began).toBeLessThan(1_000);
  });

  it('does nothing when the signal was already fired', async () => {
    const workshop = new ScriptedWorkshop();
    const engine = createFakeBuildEngine([{ do: 'write', path: 'a.liquid', content: 'x' }]);
    const { input, controller } = engineInput(workshop);
    controller.abort();
    expect(await engine.run(input)).toMatchObject({ kind: 'failed', cause: 'cancelled' });
    expect(workshop.files.size).toBe(0);
  });

  it('never throws for a broken workshop: it returns failed as the engine', async () => {
    const workshop = new ScriptedWorkshop();
    workshop.writeFile = () => Promise.reject(new Error('disk full'));
    const engine = createFakeBuildEngine([{ do: 'write', path: 'a.liquid', content: 'x' }]);
    expect(await engine.run(engineInput(workshop).input)).toMatchObject({ kind: 'failed', cause: 'engine', message: expect.stringContaining('disk full') });
  });

  it('can run a command in the workshop, for tests that need a link or an odd file', async () => {
    const workshop = new ScriptedWorkshop();
    const engine = createFakeBuildEngine([{ do: 'exec', argv: ['ln', '-s', '/etc/passwd', 'assets/x.png'] }]);
    await engine.run(engineInput(workshop).input);
    expect(workshop.execs[0]?.argv).toEqual(['ln', '-s', '/etc/passwd', 'assets/x.png']);
    expect(workshop.execs[0]?.options.cwd).toBe(THEME_ROOT);
  });

  it('plays a different script for each run, so a question and its answer can be one test', async () => {
    const engine = createFakeBuildEngine((_input, run) =>
      run === 0
        ? [{ do: 'ask', text: 'اللون؟', options: [] }]
        : [{ do: 'finish', summary: 'تم' }],
    );
    const workshop = new ScriptedWorkshop();
    expect((await engine.run(engineInput(workshop).input)).kind).toBe('question');
    expect((await engine.run(engineInput(workshop).input)).kind).toBe('finished');
    expect(engine.runs).toHaveLength(2);
  });

  it('is named, as the port requires', () => {
    expect(createFakeBuildEngine([]).name).toBe('fake');
  });
});
