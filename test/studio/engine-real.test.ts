// What only the real engine can show (the contract suite holds what both share):
// dsh, in the real image, routes to the relay with the job token and the pinned
// model id; sends only fields a strict relay accepts; reaches the tool door from
// inside the workshop; leaves no secret in the workshop; and does not outlive
// the run. The model is a local server; a real model is BLD-1 and BLD-13.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDshBuildEngine } from '../../src/modules/studio/infra/engine/engine.ts';
import { enginePaths } from '../../src/modules/studio/infra/engine/pin.ts';
import { engineInput } from '../support/engine-input.ts';
import { asCheckRequest } from '../support/tool-wire.ts';
import { THEME_CONTRACT_VIEW } from '../support/theme-contract.ts';
import { REAL_MODEL_ID, REAL_THEME_ROOT, RealEngineRig, turns } from '../support/real-engine-rig.ts';

let rig: RealEngineRig;
beforeAll(async () => { rig = await RealEngineRig.start(); }, 120_000);
afterAll(async () => { await rig.stop(); }, 120_000);

/**
 * Every top-level field of a chat request dsh sends at this pin. The relay
 * accepts a fixed list and rejects the rest (spec 12.6, BLD-10), so a package
 * bump that adds a field must fail here, loudly, before it fails in production.
 */
const KNOWN_REQUEST_FIELDS = ['max_completion_tokens', 'messages', 'model', 'stream', 'stream_options', 'tools'];

describe('the real engine in the real image', () => {
  it('routes to the relay url with the job token and the pinned model id, sending only known fields', async () => {
    rig.model.script = turns({ kind: 'text', text: 'done' });
    const workshop = await rig.workshop();
    const { input } = engineInput(workshop, { themeRoot: REAL_THEME_ROOT, doors: rig.doors() });
    const outcome = await createDshBuildEngine({ contract: THEME_CONTRACT_VIEW }).run(input);

    expect(outcome.kind).toBe('finished');
    const chats = rig.model.chats();
    expect(chats.length).toBeGreaterThan(0);
    for (const request of chats) {
      expect(request.path).toBe('/v1/chat/completions');
      expect(request.authorization).toBe(`Bearer ${rig.token}`);
      expect(request.body['model']).toBe(REAL_MODEL_ID);
      for (const field of Object.keys(request.body)) expect(KNOWN_REQUEST_FIELDS, `unexpected request field "${field}"`).toContain(field);
    }
  }, 120_000);

  it('reaches the tool door from inside the workshop with the job token, from the theme root', async () => {
    const written = { name: 'write', arguments: { file_path: `${REAL_THEME_ROOT}/sections/hero.liquid`, content: '<h1>hi</h1>' } };
    rig.model.script = turns(
      { kind: 'tools', calls: [written] },
      { kind: 'tools', calls: [{ name: 'mcp__arabfy__check_theme', arguments: {} }, { name: 'mcp__arabfy__read_store', arguments: {} }] },
      { kind: 'text', text: 'checked' },
    );
    rig.door.seen.length = 0;
    rig.door.handler = (tool) =>
      tool === 'check_theme'
        ? { status: 200, json: { passed: false, problems: [{ code: 'b3.tag_not_allowed', file: 'sections/hero.liquid', message: 'include is not allowed' }] } }
        : { status: 200, json: { summary: 'STORE-SUMMARY-FROM-DOOR: عطر الشرق' } };
    const workshop = await rig.workshop();
    const { input } = engineInput(workshop, { themeRoot: REAL_THEME_ROOT, doors: rig.doors() });

    const outcome = await createDshBuildEngine({ contract: THEME_CONTRACT_VIEW }).run(input);

    expect(outcome.kind).toBe('finished');
    expect(rig.door.seen.map((seen) => seen.tool).toSorted()).toEqual(['check_theme', 'read_store']);
    for (const seen of rig.door.seen) expect(seen.authorization).toBe(`Bearer ${rig.token}`);
    const check = asCheckRequest(rig.door.seen.find((seen) => seen.tool === 'check_theme')?.body);
    expect(check.files.map((file) => file.path)).toContain('sections/hero.liquid');
    expect(check.files.find((file) => file.path === 'sections/hero.liquid')?.content).toBe('<h1>hi</h1>');
    // The door's answers came back to the model as tool results.
    const last = JSON.stringify(rig.model.chats().at(-1)?.body['messages']);
    expect(last).toContain('b3.tag_not_allowed');
    expect(last).toContain('STORE-SUMMARY-FROM-DOOR');
  }, 120_000);

  it('leaves no token in any file of the workshop, and no dsh alive after the run', async () => {
    rig.model.script = turns({ kind: 'text', text: 'done' });
    const workshop = await rig.workshop();
    const { input } = engineInput(workshop, { themeRoot: REAL_THEME_ROOT, doors: rig.doors() });
    await createDshBuildEngine({ contract: THEME_CONTRACT_VIEW }).run(input);

    const paths = enginePaths('/work');
    expect(new TextDecoder().decode(await workshop.readFile(paths.patch, 1_000_000))).toContain('ARABFY_DOOR_TOKEN: !!js process.env.ARABFY_DOOR_TOKEN');
    const leaked = await workshop.exec(['sh', '-c', `grep -rlF -- ${rig.token} /work /tmp 2>/dev/null; true`]);
    expect(leaked.stdout.trim()).toBe('');
    const alive = await workshop.exec(['sh', '-c', 'pgrep -f "[/]opt/arabfy" >/dev/null && echo up || echo down']);
    expect(alive.stdout.trim()).toBe('down');
  }, 120_000);

  it('says what the relay said when it refuses a request, so the merchant\'s message can name the cause', async () => {
    rig.model.script = turns({ kind: 'error', status: 400, message: 'field not allowed: foo' });
    const workshop = await rig.workshop();
    const { input } = engineInput(workshop, { themeRoot: REAL_THEME_ROOT, doors: rig.doors() });
    const outcome = await createDshBuildEngine({ contract: THEME_CONTRACT_VIEW }).run(input);
    expect(outcome).toMatchObject({ kind: 'failed', cause: 'provider', retryable: false });
    expect(outcome.kind === 'failed' ? outcome.message : '').toContain('field not allowed');
  }, 120_000);

  it('releases its request at the relay when stopped, so spending stops', async () => {
    rig.model.script = turns({ kind: 'hang' });
    const workshop = await rig.workshop();
    const { input, controller } = engineInput(workshop, { themeRoot: REAL_THEME_ROOT, doors: rig.doors() });
    const running = createDshBuildEngine({ contract: THEME_CONTRACT_VIEW, cancelGraceMs: 3_000 }).run(input);
    const until = Date.now() + 90_000;
    while (rig.model.openStreams() === 0 && Date.now() < until) await new Promise((resolve) => { setTimeout(resolve, 100); });
    expect(rig.model.openStreams()).toBeGreaterThan(0);
    controller.abort();
    expect(await running).toMatchObject({ kind: 'failed', cause: 'cancelled' });
    const settle = Date.now() + 5_000;
    while (rig.model.openStreams() > 0 && Date.now() < settle) await new Promise((resolve) => { setTimeout(resolve, 100); });
    expect(rig.model.openStreams()).toBe(0);
  }, 120_000);
});
