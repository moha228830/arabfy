// How the engine brings dsh up inside a workshop (moved from nobel
// src/engines/dsh/launch.ts): the overlay that routes dsh's one model to the
// relay, the processes it starts, and what it refuses to leak.
import { describe, expect, it } from 'vitest';
import { launchDsh, detectDshBanner, stopDsh } from '../../src/modules/studio/infra/engine/launch.ts';
import { renderDshPatch } from '../../src/modules/studio/infra/engine/overlay.ts';
import { DSH_BIN, DSH_PUBLIC_PORT, DSH_VERSION, enginePaths, FORWARD_SCRIPT } from '../../src/modules/studio/infra/engine/pin.ts';
import { ScriptedWorkshop, type ExecCall } from '../support/workshop-double.ts';

const doors = {
  relayUrl: 'http://10.0.5.2:8080/v1',
  toolsUrl: 'http://10.0.5.2:8081/tools',
  token: 'job-secret-token-0123456789',
  modelId: 'anthropic/claude-sonnet-4.5-20250929',
};
const route = { contextWindow: 200_000, maxTokens: 16_000, vision: false, cacheMarkers: false };
const BANNER = 'dsh web: http://127.0.0.1:3080/?token=abcDEF123_-xyz'; // gitleaks:allow (fake token)

/** A workshop whose dsh is installed, prints its banner, and stays alive. */
function healthy(): ScriptedWorkshop {
  let started = false;
  return new ScriptedWorkshop('w', (call: ExecCall) => {
    const line = call.argv.join(' ');
    if (line.includes(`exec '${DSH_BIN}'`)) started = true;
    if (line.includes('package.json')) return { exitCode: 0, stdout: DSH_VERSION, stderr: '' };
    if (line.includes('tail -c')) return { exitCode: 0, stdout: started ? `starting\n${BANNER}\n` : '', stderr: '' };
    if (line.includes('pgrep')) return { exitCode: 0, stdout: started ? 'up' : '', stderr: '' };
    return undefined;
  });
}

describe('renderDshPatch', () => {
  const patch = renderDshPatch({ doors, route });

  it('routes the one model to the relay with the key read from the environment', () => {
    expect(patch).toContain('baseURL: "http://10.0.5.2:8080/v1"');
    expect(patch).toContain('apiKeyEnv: ARABFY_MODEL_TOKEN');
    expect(patch).toContain('api: "openai-completions"');
    expect(patch).toContain('- id: "anthropic/claude-sonnet-4.5-20250929"');
    expect(patch).toContain('model: "anthropic/claude-sonnet-4.5-20250929"');
  });

  it('never writes a token into the overlay file, which lives inside the workshop', () => {
    expect(patch).not.toContain(doors.token);
    expect(patch).toContain('ARABFY_DOOR_TOKEN: !!js process.env.ARABFY_DOOR_TOKEN');
  });

  it('mounts the tool client with the door url and the theme root as its directory', () => {
    expect(patch).toContain('serverName: arabfy');
    expect(patch).toContain('"/opt/arabfy/arabfy-tools.mjs"');
    expect(patch).toContain('ARABFY_TOOLS_URL: "http://10.0.5.2:8081/tools"');
    expect(patch).toContain('cwd: !!js process.cwd()');
  });

  it('declares cache markers only when the model takes them', () => {
    expect(patch).not.toContain('cacheControlFormat');
    expect(renderDshPatch({ doors, route: { ...route, cacheMarkers: true } })).toContain('cacheControlFormat: "anthropic"');
  });

});

describe('detectDshBanner', () => {
  it('takes the last banner in the log', () => {
    const log = 'dsh web: http://127.0.0.1:3080/?token=OLD\nnoise\ndsh web: http://127.0.0.1:3080/?token=NEW_one-1';
    expect(detectDshBanner(log)).toEqual({ port: 3080, token: 'NEW_one-1' });
  });
  it('finds nothing in a log without one', () => {
    expect(detectDshBanner('Error: boom')).toBeUndefined();
  });
});

describe('launchDsh', () => {
  it('starts dsh in the theme root, the relay beside it, and returns the url and launch token', async () => {
    const workshop = healthy();
    const server = await launchDsh(workshop, { themeRoot: '/workspace/theme', paths: enginePaths('/work'), doors, route, pollMs: 1 });
    expect(server).toMatchObject({ baseUrl: 'http://10.0.5.9:3081', token: 'abcDEF123_-xyz' }); // gitleaks:allow (fake token)

    const background = workshop.execs.filter((call) => call.options.background === true);
    const dsh = background.find((call) => call.argv.join(' ').includes(DSH_BIN));
    const forward = background.find((call) => call.argv.join(' ').includes(FORWARD_SCRIPT));
    expect(dsh?.options.cwd).toBe('/workspace/theme');
    expect(dsh?.argv.join(' ')).toContain('--host 127.0.0.1');
    expect(dsh?.argv.join(' ')).toContain("--trusted-host '10.0.5.9:3081'");
    expect(forward?.argv.join(' ')).toContain(`${String(DSH_PUBLIC_PORT)} 3080`);
  });

  it('hands the tokens to dsh in its environment and nowhere else', async () => {
    const workshop = healthy();
    await launchDsh(workshop, { themeRoot: '/workspace/theme', paths: enginePaths('/work'), doors, route, pollMs: 1 });
    const dsh = workshop.execs.find((call) => call.options.background === true && call.argv.join(' ').includes(DSH_BIN));
    expect(dsh?.options.env).toMatchObject({
      ARABFY_MODEL_TOKEN: doors.token,
      ARABFY_DOOR_TOKEN: doors.token,
      ARABFY_TOOLS_URL: doors.toolsUrl,
      DSH_PERMISSION_MODE: 'danger-full-access',
      DSH_TELEMETRY_DISABLED: '1',
      // The workshop's /tmp is noexec; dsh's native loader would copy its addon there and fail to map it.
      NARB_DISABLE_NATIVE_CACHE: '1',
    });
    for (const call of workshop.execs) expect(call.argv.join(' ')).not.toContain(doors.token);
    for (const [path, content] of workshop.files) if (path !== 'x') expect(String(content)).not.toContain(doors.token);
  });

  it('stops a dsh left by an earlier run before it starts its own', async () => {
    const workshop = healthy();
    await launchDsh(workshop, { themeRoot: '/workspace/theme', paths: enginePaths('/work'), doors, route, pollMs: 1 });
    const lines = workshop.execs.map((call) => call.argv.join(' '));
    const kill = lines.findIndex((line) => line.includes('pkill'));
    const start = lines.findIndex((line) => line.includes(`exec '${DSH_BIN}'`));
    expect(kill).toBeGreaterThanOrEqual(0);
    expect(kill).toBeLessThan(start);
  });

  it('refuses a workshop whose image lacks the pinned release', async () => {
    const workshop = new ScriptedWorkshop('w', (call) => (call.argv.join(' ').includes('package.json') ? { exitCode: 1, stdout: '', stderr: '' } : undefined));
    await expect(launchDsh(workshop, { themeRoot: '/workspace/theme', paths: enginePaths('/work'), doors, route, pollMs: 1 })).rejects.toThrow(/dsh 0\.1\.7-rc\.2 is not installed/);
  });

  it('says how dsh died when it exits before announcing itself', async () => {
    const workshop = new ScriptedWorkshop('w', (call) => {
      const line = call.argv.join(' ');
      if (line.includes('package.json')) return { exitCode: 0, stdout: DSH_VERSION, stderr: '' };
      if (line.includes('tail -c')) return { exitCode: 0, stdout: 'Error: bad overlay at line 3', stderr: '' };
      if (line.includes('pgrep')) return { exitCode: 1, stdout: '', stderr: '' };
      return undefined;
    });
    await expect(launchDsh(workshop, { themeRoot: '/workspace/theme', paths: enginePaths('/work'), doors, route, pollMs: 1 })).rejects.toThrow(/exited before announcing itself: Error: bad overlay at line 3/);
  });

  it('gives up when dsh never announces itself, with the log tail', async () => {
    let started = false;
    const workshop = new ScriptedWorkshop('w', (call) => {
      const line = call.argv.join(' ');
      if (line.includes(`exec '${DSH_BIN}'`)) started = true;
      if (line.includes('package.json')) return { exitCode: 0, stdout: DSH_VERSION, stderr: '' };
      if (line.includes('tail -c')) return { exitCode: 0, stdout: 'loading plugins', stderr: '' };
      if (line.includes('pgrep')) return { exitCode: 0, stdout: started ? 'up' : '', stderr: '' };
      return undefined;
    });
    await expect(launchDsh(workshop, { themeRoot: '/workspace/theme', paths: enginePaths('/work'), doors, route, pollMs: 1, deadlineMs: 20 })).rejects.toThrow(/did not announce itself in time: loading plugins/);
  });
});

/** A workshop whose dsh and forwarder never die of a polite signal: the slowest stop there is. */
function stubborn(): ScriptedWorkshop {
  return new ScriptedWorkshop('w', (call) => (call.argv.join(' ').includes('pgrep') ? { exitCode: 0, stdout: 'up', stderr: '' } : undefined));
}

describe('stopDsh', () => {
  it('on a stop order, kills dsh and its forwarder at once in one command, and waits for nothing', async () => {
    const workshop = stubborn();
    const began = Date.now();
    await stopDsh(workshop, { hard: true, pollMs: 1 });
    expect(Date.now() - began).toBeLessThan(500);
    const lines = workshop.execs.map((call) => call.argv.join(' '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('pkill -9');
    expect(lines[0]).toContain('dsh');
    expect(lines[0]).toContain('arabfy-forward');
  });

  it('after a normal run, asks both to stop together and waits one bounded time for both, never one after the other', async () => {
    const workshop = stubborn();
    const began = Date.now();
    await stopDsh(workshop, { pollMs: 5, exitWaitMs: 200 });
    // One shared wait of 200 ms, then a hard kill: not 200 ms per process.
    expect(Date.now() - began).toBeLessThan(380);
    const lines = workshop.execs.map((call) => call.argv.join(' '));
    expect(lines.filter((line) => line.includes('pkill') && !line.includes('-9'))).toHaveLength(1);
    expect(lines.filter((line) => line.includes('pkill -9'))).toHaveLength(1);
  });
});
