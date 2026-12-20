// The composition root builds the panel on the real thing (spec 5): identity and
// stores on Postgres, the Postgres audit, a mail sender that logs the recipient
// only, and a typed hook for the plugins another module brings. The old
// placeholders (nobody has a session, nobody is an actor) are gone.
import { z } from 'zod';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { startApplication, type Application, type PlatformServices } from '../../src/main.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const Id = z.object({ id: z.string() });
const Line = z.record(z.string(), z.unknown());
const FREE_PORTS = { APP_PORT: '0', STOREFRONT_PORT: '0' };

let td: TestDatabase;
let running: Application | undefined;

const SAVED_DATABASE = process.env['PGDATABASE'];

beforeAll(async () => {
  td = await createTestDatabase();
  // The program opens its own pools from the environment: point them at this file's database.
  process.env['PGDATABASE'] = td.name;
  await td.admin.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");
  return async () => {
    if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
    else process.env['PGDATABASE'] = SAVED_DATABASE;
    await td.drop();
  };
});

afterEach(async () => {
  await running?.stop();
  running = undefined;
});

async function start(extra: (services: PlatformServices) => readonly RoutePlugin[] = () => []): Promise<{ base: string; services: PlatformServices }> {
  let captured: PlatformServices | undefined;
  running = await startApplication(loadConfig(FREE_PORTS), {
    extraPlugins: (services) => {
      captured = services;
      return extra(services);
    },
  });
  const port = running.listeners.addresses().find((b) => b.name === 'app')?.port;
  if (captured === undefined) throw new Error('extraPlugins was not asked for');
  return { base: `http://127.0.0.1:${String(port)}`, services: captured };
}

async function signUp(services: PlatformServices): Promise<{ token: string; accountId: string; email: string }> {
  const email = `main-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const result = await services.identity.register({ email, password: 'correct horse battery', ip: '10.0.0.1' });
  return { token: result.sessionToken, accountId: result.accountId, email };
}

describe('the panel in the running program', () => {
  it('knows who is signed in: a real session opens /v1/account, none does not', async () => {
    const { base, services } = await start();
    const a = await signUp(services);
    expect((await fetch(`${base}/v1/account`)).status).toBe(401);
    const ok = await fetch(`${base}/v1/account`, { headers: { authorization: `Bearer ${a.token}` } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ accountId: a.accountId, email: a.email });
  }, 60_000);

  it('makes a store for the account and lists it, and writes the audit line of the request', async () => {
    const { base, services } = await start();
    const a = await signUp(services);
    const headers = { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' };
    const created = await fetch(`${base}/v1/stores`, { method: 'POST', headers, body: JSON.stringify({ name: 'Main shop', currency: 'SAR' }) });
    expect(created.status).toBe(201);
    const store = Id.parse(await created.json());
    const list = await fetch(`${base}/v1/stores`, { headers });
    expect(z.array(Id).parse(await list.json()).map((s) => s.id)).toEqual([store.id]);
    // A store the account does not own is not there for it.
    const other = await signUp(services);
    const foreign = await fetch(`${base}/v1/stores/${store.id}/members`, { headers: { authorization: `Bearer ${other.token}` } });
    expect(foreign.status).toBe(404);
    await vi.waitFor(async () => {
      const lines = await td.admin.query('SELECT action, actor_kind, outcome FROM account_audit_log WHERE actor_id = $1', [a.accountId]);
      // Creating a store has no store yet when the request starts: it is an account-level line.
      expect(lines.rows).toEqual([{ action: 'POST /v1/stores', actor_kind: 'account', outcome: 'ok' }]);
    });
  }, 60_000);

  it('answers a refusal in the words of the module that raised it', async () => {
    const { base, services } = await start();
    const a = await signUp(services);
    const r = await fetch(`${base}/v1/account/password`, {
      method: 'POST',
      headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json', 'accept-language': 'en' },
      body: JSON.stringify({ currentPassword: 'correct horse battery', newPassword: 'short' }),
    });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ code: 'password.too_short', message: 'The password is shorter than the minimum (10 characters)' });
  }, 60_000);

  it('sends the confirmation through the log sender: the recipient is written, the code never', async () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    try {
      const { base, services } = await start();
      const a = await signUp(services);
      const r = await fetch(`${base}/v1/account/email/start`, { method: 'POST', headers: { authorization: `Bearer ${a.token}` } });
      expect(r.status).toBe(204);
      const mail = written.map((line) => Line.parse(JSON.parse(line))).filter((line) => line['event'] === 'mail.confirmation');
      expect(mail).toHaveLength(1);
      expect(Object.keys(mail[0] ?? {}).toSorted()).toEqual(['at', 'event', 'to']);
      expect(mail[0]?.['to']).toBe(`***@${a.email.split('@')[1] ?? ''}`);
      const code = await td.admin.query('SELECT 1 FROM email_confirmations WHERE account_id = $1', [a.accountId]);
      expect(code.rows).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  }, 60_000);

  it('serves the plugins another module brings, with the composed services, and they need a session like any route', async () => {
    const { base, services } = await start((composed) => [
      (routes) => {
        routes.get('/api/extra/whoami', { kind: 'principal' }, ({ principal }) => ({ id: principal.id, kind: principal.kind, hasIdentity: typeof composed.identity.authenticator.authenticate }));
      },
    ]);
    expect((await fetch(`${base}/api/extra/whoami`)).status).toBe(401);
    const a = await signUp(services);
    const ok = await fetch(`${base}/api/extra/whoami`, { headers: { authorization: `Bearer ${a.token}` } });
    expect(await ok.json()).toEqual({ id: a.accountId, kind: 'account', hasIdentity: 'function' });
  }, 60_000);

  it('still refuses a route nobody declared', async () => {
    const { base } = await start();
    expect((await fetch(`${base}/v1/stores/${crypto.randomUUID()}/products`)).status).toBe(404);
  }, 60_000);
});

describe('the mail transport setting', () => {
  it('defaults to the log sender and refuses a transport that is not built yet, so a deployment cannot run on the wrong one by accident', () => {
    expect(loadConfig(FREE_PORTS).mail).toEqual({ transport: 'log' });
    expect(() => loadConfig({ ...FREE_PORTS, MAIL_TRANSPORT: 'smtp' })).toThrow(/MAIL_TRANSPORT/);
  });
});
