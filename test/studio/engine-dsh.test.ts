// The real engine's logic with dsh itself scripted: how a turn's ending becomes
// the port's outcome, what is written into the workshop first, what is always
// cleaned up, and that a stop is honoured. The real dsh in the real image is
// the contract suite's job (engine-contract.test.ts).
import { describe, expect, it } from 'vitest';
import { createDshBuildEngine, type DshEngineDeps } from '../../src/modules/studio/infra/engine/engine.ts';
import { DshSession } from '../../src/modules/studio/infra/engine/session.ts';
import { DSH_SKILLS_DIR, enginePaths } from '../../src/modules/studio/infra/engine/pin.ts';
import { FakeDsh } from '../support/fake-dsh.ts';
import { THEME_CONTRACT_VIEW as contract } from '../support/theme-contract.ts';
import { engineInput, TEST_DOORS, THEME_ROOT } from '../support/engine-input.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';

interface Rig {
  readonly dsh: FakeDsh;
  readonly stopped: { count: number; hard: boolean[] };
  readonly launched: { count: number; themeRoot?: string };
  readonly deps: DshEngineDeps;
}

function rig(launchError?: Error): Rig {
  const dsh = new FakeDsh();
  const stopped: Rig['stopped'] = { count: 0, hard: [] };
  const launched: Rig['launched'] = { count: 0 };
  const deps: DshEngineDeps = {
    launch: (_workshop, options) => {
      launched.count += 1;
      launched.themeRoot = options.themeRoot;
      return launchError === undefined ? Promise.resolve({ baseUrl: 'http://x', token: 't' }) : Promise.reject(launchError);
    },
    openSession: (_server, cwd) => DshSession.open(dsh, cwd, { cancelGraceMs: 20 }),
    stop: (_workshop, hard) => {
      stopped.count += 1;
      stopped.hard.push(hard);
      return Promise.resolve();
    },
  };
  return { dsh, stopped, launched, deps };
}

const say = (dsh: FakeDsh, text: string): void => {
  dsh.event('assistant/message', { turn: 1, message: { content: [{ type: 'text', text }] } });
};

describe('createDshBuildEngine', () => {
  it('writes the facts and the skills, launches dsh in the theme root, and finishes with the last thing dsh said', async () => {
    const { dsh, deps, launched } = rig();
    const workshop = new ScriptedWorkshop();
    dsh.onPrompt = (id) => {
      dsh.startTurn(id);
      say(dsh, 'بدأت');
      say(dsh, 'بنيتُ الصفحة الرئيسية وأجتاز الثيم الفحص.');
      dsh.endTurn(1);
    };
    const outcome = await createDshBuildEngine({ deps, contract }).run(engineInput(workshop).input);

    expect(outcome).toEqual({ kind: 'finished', summary: 'بنيتُ الصفحة الرئيسية وأجتاز الثيم الفحص.' });
    expect(launched.themeRoot).toBe(THEME_ROOT);
    expect(workshop.text(enginePaths('/work').factsFile)).toContain('عقد الثيم');
    expect(workshop.files.has(`${THEME_ROOT}/${DSH_SKILLS_DIR}/build-theme/SKILL.md`)).toBe(true);
  });

  it('sends the composed prompt: the skill, the context pack and the merchant\'s words', async () => {
    const { dsh, deps } = rig();
    dsh.onPrompt = (id) => { dsh.startTurn(id); dsh.endTurn(1); };
    await createDshBuildEngine({ deps, contract }).run(engineInput(new ScriptedWorkshop()).input);
    const prompt = JSON.stringify(dsh.called('session/prompt')[0]?.args);
    expect(prompt).toContain('build-theme');
    expect(prompt).toContain('عطر الشرق');
    expect(prompt).toContain('ابنِ متجرًا لبيع العطور');
  });

  it('turns a question into the question outcome, with the option labels, and cleans up', async () => {
    const { dsh, deps, stopped } = rig();
    dsh.onPrompt = (id) => {
      dsh.startTurn(id);
      dsh.waterfall('user-questions/request', { questions: [{ id: 'q', question: 'ما نوع العطور؟', options: [{ label: 'شرقية' }, { label: 'غربية' }] }] });
    };
    const outcome = await createDshBuildEngine({ deps, contract }).run(engineInput(new ScriptedWorkshop()).input);
    expect(outcome).toEqual({ kind: 'question', question: { text: 'ما نوع العطور؟', options: ['شرقية', 'غربية'] } });
    expect(dsh.called('session/cancel')).toHaveLength(1);
    expect(stopped.count).toBe(1);
    // Not a stop order: the polite stop, bounded.
    expect(stopped.hard).toEqual([false]);
    expect(dsh.sock.closed).toBe(true);
  });

  it('puts several questions in one text and offers no options', async () => {
    const { dsh, deps } = rig();
    dsh.onPrompt = (id) => {
      dsh.startTurn(id);
      dsh.waterfall('user-questions/request', {
        questions: [
          { id: 'a', question: 'اللون؟', options: [{ label: 'x' }] },
          { id: 'b', question: 'الخط؟', options: [{ label: 'y' }] },
        ],
      });
    };
    const outcome = await createDshBuildEngine({ deps, contract }).run(engineInput(new ScriptedWorkshop()).input);
    expect(outcome).toEqual({ kind: 'question', question: { text: '1. اللون؟\n2. الخط؟', options: [] } });
  });

  it.each([
    ['429 Too Many Requests', true],
    ['503 Service Unavailable', true],
    ['fetch failed: ECONNRESET', true],
    ['401 Unauthorized: invalid token', false],
    ['400 Bad Request: field not allowed', false],
    ['402 Payment Required', false],
  ])('turns a model failure "%s" into a provider failure (retryable: %s)', async (detail, retryable) => {
    const { dsh, deps } = rig();
    dsh.onPrompt = (id) => { dsh.startTurn(id); dsh.endTurn(1, { kind: 'error', error: { message: detail } }); };
    const outcome = await createDshBuildEngine({ deps, contract }).run(engineInput(new ScriptedWorkshop()).input);
    expect(outcome).toMatchObject({ kind: 'failed', cause: 'provider', retryable });
    expect(outcome.kind === 'failed' ? outcome.message : '').toContain(detail);
  });

  it('calls a ceiling hit a timeout, and an unfinished stream a retryable engine failure', async () => {
    const slow = rig();
    slow.dsh.onPrompt = (id) => { slow.dsh.startTurn(id); };
    const capped = await createDshBuildEngine({ contract, deps: slow.deps, maxTurnMs: 30, cancelGraceMs: 20 }).run(engineInput(new ScriptedWorkshop()).input);
    expect(capped).toMatchObject({ kind: 'failed', cause: 'timeout', retryable: false });

    const lost = rig();
    lost.dsh.onPrompt = (id) => { lost.dsh.startTurn(id); lost.dsh.sock.end('session/follow'); };
    expect(await createDshBuildEngine({ deps: lost.deps, contract }).run(engineInput(new ScriptedWorkshop()).input)).toMatchObject({
      kind: 'failed', cause: 'engine', retryable: true,
    });
  });

  it('does not retry a turn that ran out of tokens', async () => {
    const { dsh, deps } = rig();
    dsh.onPrompt = (id) => { dsh.startTurn(id); dsh.endTurn(1, { kind: 'max-tokens' }); };
    expect(await createDshBuildEngine({ deps, contract }).run(engineInput(new ScriptedWorkshop()).input)).toMatchObject({
      kind: 'failed', cause: 'engine', retryable: false,
    });
  });

  it('reports files dsh wrote as theme-relative file_changed events, and every call as a tool event', async () => {
    const { dsh, deps } = rig();
    dsh.onPrompt = (id) => {
      dsh.startTurn(id);
      dsh.event('tool/call', { turn: 1, callId: 'a', name: 'write', arguments: JSON.stringify({ file_path: `${THEME_ROOT}/sections/hero.liquid`, content: 'x' }) });
      dsh.event('tool/call', { turn: 1, callId: 'b', name: 'edit', arguments: JSON.stringify({ file_path: 'assets/theme.css' }) });
      dsh.event('tool/call', { turn: 1, callId: 'c', name: 'write', arguments: JSON.stringify({ file_path: '/etc/passwd' }) });
      dsh.event('tool/call', { turn: 1, callId: 'd', name: 'mcp__arabfy__check_theme', arguments: '{}' });
      dsh.endTurn(1);
    };
    const { input, events } = engineInput(new ScriptedWorkshop());
    await createDshBuildEngine({ deps, contract }).run(input);
    expect(events.filter((e) => e.kind === 'file_changed')).toEqual([
      { kind: 'file_changed', path: 'sections/hero.liquid' },
      { kind: 'file_changed', path: 'assets/theme.css' },
    ]);
    expect(events.filter((e) => e.kind === 'tool').map((e) => e.kind === 'tool' && e.name)).toEqual(['write', 'edit', 'write', 'mcp__arabfy__check_theme']);
  });

  it('never turns a call into a line of progress: a command or a path is not for the merchant, and the event carries only the tool\'s name', async () => {
    const { dsh, deps } = rig();
    dsh.onPrompt = (id) => {
      dsh.startTurn(id);
      dsh.event('tool/call', { turn: 1, callId: 'a', name: 'bash', arguments: JSON.stringify({ command: 'cd /work/theme && find . -type f' }) });
      dsh.event('tool/call', { turn: 1, callId: 'b', name: 'grep', arguments: JSON.stringify({ pattern: 'hero', path: '/work/theme' }) });
      dsh.endTurn(1);
    };
    const { input, events } = engineInput(new ScriptedWorkshop());
    await createDshBuildEngine({ deps, contract }).run(input);
    expect(JSON.stringify(events)).not.toMatch(/\/work|find \.|hero/);
    expect(events.filter((e) => e.kind === 'step')).toEqual([]);
  });

  it('stops within the grace when the signal fires mid-turn, as cancelled, and cleans up', async () => {
    const { dsh, deps, stopped } = rig();
    dsh.onPrompt = (id) => { dsh.startTurn(id); };
    const { input, controller } = engineInput(new ScriptedWorkshop());
    setTimeout(() => { controller.abort(); }, 10);
    const began = Date.now();
    const outcome = await createDshBuildEngine({ deps, contract, cancelGraceMs: 20 }).run(input);
    expect(outcome).toMatchObject({ kind: 'failed', cause: 'cancelled', retryable: false });
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(stopped.count).toBe(1);
    // A stop order kills hard: no polite wait that could push the stop past 20 s (spec 12.2 rule 5).
    expect(stopped.hard).toEqual([true]);
  });

  it('does not launch anything when the signal was already fired', async () => {
    const { deps, launched } = rig();
    const { input, controller } = engineInput(new ScriptedWorkshop());
    controller.abort();
    expect(await createDshBuildEngine({ deps, contract }).run(input)).toMatchObject({ kind: 'failed', cause: 'cancelled' });
    expect(launched.count).toBe(0);
  });

  it('returns a launch failure as an engine failure instead of throwing', async () => {
    const { deps, stopped } = rig(new Error('dsh did not announce itself in time: loading'));
    const outcome = await createDshBuildEngine({ deps, contract }).run(engineInput(new ScriptedWorkshop()).input);
    expect(outcome).toMatchObject({ kind: 'failed', cause: 'engine', retryable: true });
    expect(outcome.kind === 'failed' ? outcome.message : '').toContain('did not announce');
    expect(stopped.count).toBe(1);
  });

  it('does not retry a workshop whose image is not the pinned one', async () => {
    const { DshNotInstalled } = await import('../../src/modules/studio/infra/engine/launch.ts');
    const { deps } = rig(new DshNotInstalled('0.1.7-rc.2', 'nothing'));
    expect(await createDshBuildEngine({ deps, contract }).run(engineInput(new ScriptedWorkshop()).input)).toMatchObject({
      kind: 'failed', cause: 'engine', retryable: false,
    });
  });

  it('refuses an import job: it needs the data tools of a later milestone', async () => {
    const { deps, launched } = rig();
    const outcome = await createDshBuildEngine({ deps, contract }).run(engineInput(new ScriptedWorkshop(), { mode: 'import' }).input);
    expect(outcome).toMatchObject({ kind: 'failed', cause: 'engine', retryable: false });
    expect(launched.count).toBe(0);
  });

  it('is named, and never puts the token into anything it writes', async () => {
    const { dsh, deps } = rig();
    dsh.onPrompt = (id) => { dsh.startTurn(id); dsh.endTurn(1); };
    const workshop = new ScriptedWorkshop();
    const engine = createDshBuildEngine({ deps, contract });
    await engine.run(engineInput(workshop).input);
    expect(engine.name).toBe('dsh');
    for (const content of workshop.files.values()) expect(String(content)).not.toContain(TEST_DOORS.token);
  });
});
