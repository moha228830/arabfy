// How an E2B workshop is wired to the platform and the platform to it (spec §5.4): the engine is
// given the PUBLIC doors the workshop says it has (not the private address and the listener ports),
// and every request the platform makes to the engine inside a sandbox carries the sandbox's
// traffic token (login, calls and the stream socket), because a sandbox's own ports are not public.
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { doorsFor } from '../../src/modules/studio/application/runner/run-job.ts';
import { launchDsh } from '../../src/modules/studio/infra/engine/launch.ts';
import { DSH_BIN, DSH_VERSION, enginePaths } from '../../src/modules/studio/infra/engine/pin.ts';
import { DshWire } from '../../src/modules/studio/infra/engine/wire.ts';
import { portOf } from '../support/net.ts';
import { ScriptedWorkshop, type ExecCall } from '../support/workshop-double.ts';

/** A `fetch` that answers from the handler, which sees the headers the request carried. */
function fetchWith(handler: (headers: Record<string, string>) => Response): typeof fetch {
  return (_input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise.resolve(handler(Object.fromEntries(new Headers(init?.headers).entries())));
}

const config = { ports: { relay: 8090, tools: 8091 }, paths: { relay: '/v1', tools: '/tools' }, modelId: 'm' };
const BANNER = 'dsh web: http://127.0.0.1:3080/?token=abcDEF123_-xyz'; // gitleaks:allow (fake token)
const TRAFFIC = { 'e2b-traffic-access-token': 'sandbox-traffic-token' };

describe('the doors the engine is given', () => {
  it('on a private network: the workshop’s platform address, the listener ports and the paths', () => {
    expect(doorsFor(config, new ScriptedWorkshop(), 'tok')).toEqual({ relayUrl: 'http://10.0.5.1:8090/v1', toolsUrl: 'http://10.0.5.1:8091/tools', token: 'tok', modelId: 'm' });
  });

  it('on E2B: the public doors the workshop names, with no port and no private address', () => {
    const workshop = Object.assign(new ScriptedWorkshop(), { doors: { relayUrl: 'https://arabfy.example/_workshop/relay/v1', toolsUrl: 'https://arabfy.example/_workshop/tools' } });
    expect(doorsFor(config, workshop, 'tok')).toEqual({ relayUrl: 'https://arabfy.example/_workshop/relay/v1', toolsUrl: 'https://arabfy.example/_workshop/tools', token: 'tok', modelId: 'm' });
  });
});

function healthy(extra: object): ScriptedWorkshop {
  let started = false;
  const workshop = new ScriptedWorkshop('w', (call: ExecCall) => {
    const line = call.argv.join(' ');
    if (line.includes(`exec '${DSH_BIN}'`)) started = true;
    if (line.includes('package.json')) return { exitCode: 0, stdout: DSH_VERSION, stderr: '' };
    if (line.includes('tail -c')) return { exitCode: 0, stdout: started ? `${BANNER}\n` : '', stderr: '' };
    if (line.includes('pgrep')) return { exitCode: 0, stdout: started ? 'up' : '', stderr: '' };
    return undefined;
  });
  workshop.url = 'https://3081-sbx123.e2b.app';
  return Object.assign(workshop, extra);
}

const launchOptions = { paths: enginePaths('/work'), themeRoot: '/work/theme', doors: { relayUrl: 'https://p.example/_workshop/relay/v1', toolsUrl: 'https://p.example/_workshop/tools', token: 'job-token-0123456789', modelId: 'm' }, route: { contextWindow: 1, maxTokens: 1, vision: false, cacheMarkers: false }, pollMs: 1 };

describe('reaching the engine in a sandbox', () => {
  it('launch hands the platform the workshop’s traffic headers with the engine’s address', async () => {
    const server = await launchDsh(healthy({ reachHeaders: TRAFFIC }), launchOptions);
    expect(server.baseUrl).toBe('https://3081-sbx123.e2b.app');
    expect(server.headers).toEqual(TRAFFIC);
  });

  it('a workshop with no such headers gives none', async () => {
    const server = await launchDsh(healthy({}), launchOptions);
    expect(server.headers).toBeUndefined();
  });

  it('login and every call send them, and the cookie as well', async () => {
    const seen: Record<string, string>[] = [];
    const fetchStub = fetchWith((sent) => {
      seen.push(sent);
      const headers = new Headers();
      if (seen.length === 1) headers.append('set-cookie', 'dsh-auth-x=cookie1; Path=/');
      return new Response(JSON.stringify({ result: { ok: true, value: 1 } }), { status: seen.length === 1 ? 303 : 200, headers });
    });
    const wire = await DshWire.login('https://3081-sbx123.e2b.app', 'launch-token', fetchStub, TRAFFIC);
    await wire.call('x.y', {});
    expect(seen[0]?.['e2b-traffic-access-token']).toBe('sandbox-traffic-token');
    expect(seen[1]).toMatchObject({ 'e2b-traffic-access-token': 'sandbox-traffic-token', cookie: 'dsh-auth-x=cookie1' });
  });

  it('login without headers sends none (the private network)', async () => {
    const seen: Record<string, string>[] = [];
    const fetchStub = fetchWith((sent) => {
      seen.push(sent);
      return new Response('', { status: 303, headers: { 'set-cookie': 'dsh-auth-x=c; Path=/' } });
    });
    await DshWire.login('http://10.0.5.2:3081', 't', fetchStub);
    expect(Object.keys(seen[0] ?? {})).not.toContain('e2b-traffic-access-token');
  });

  it('the stream socket’s upgrade request carries them too', async () => {
    const upgrades: Record<string, string | string[] | undefined>[] = [];
    const server = createServer();
    server.on('upgrade', (request, socket) => {
      upgrades.push(request.headers);
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${String(portOf(server))}`;
      const fetchStub = fetchWith(() => new Response('', { status: 303, headers: { 'set-cookie': 'dsh-auth-x=c; Path=/' } }));
      const wire = await DshWire.login(url, 't', fetchStub, TRAFFIC);
      const socket = wire.socket();
      await socket.ready().catch(() => undefined);
      expect(upgrades[0]?.['e2b-traffic-access-token']).toBe('sandbox-traffic-token');
      expect(upgrades[0]?.['cookie']).toBe('dsh-auth-x=c');
    } finally {
      server.close();
    }
  });
});
