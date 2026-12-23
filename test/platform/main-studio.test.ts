// The studio in the running program (spec 12, 13.3, milestone 6): startApplication with the studio's
// settings given, the engine, the workshop and the browser stand-ins the program allows a test, and
// everything else real: the one application server, the storefront listener, the tool door's own
// listener behind a job token, Postgres. What it shows is that the finished pieces are wired:
// the ready themes and their start, the theme editor's lock while a build runs (THM-19), the platform
// fonts, and a merchant's attached file reaching read_upload for its own job and no other.
import { createServer, request as httpRequest } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { startApplication, type Application } from '../../src/main.ts';
import type { BuildEngine } from '../../src/modules/studio/domain/engine.ts';
import { createFakeBuildEngine, type FakeCall, type FakeStep } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import type { Workshop, WorkshopProvider } from '../../src/modules/studio/domain/workshop.ts';
import type { BrowserChecks } from '../../src/modules/themes/application/gate/types.ts';
import { STARTER_FONTS } from '../../src/modules/themes/index.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';

const QUIET_BROWSER: BrowserChecks = { run: () => Promise.resolve({ available: true, findings: [], pagesChecked: 0 }) };
const SAVED_DATABASE = process.env['PGDATABASE'];

let td: TestDatabase;
let app: Application;
let toolsPort = 0;
let platformPort = 0;
let storefrontPort = 0;
let tokenOf = 0;
const calls: (FakeCall & { readonly jobId: string })[] = [];
/** The files the next READ job asks about: a file of another job, to prove a job cannot open it. */
const foreign = { fileId: '' };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address === null || typeof address === 'string' ? reject(new Error('no port')) : resolve(address.port)));
    });
  });
}

/** A job that changes nothing fails («nothing_changed»): every job that is to succeed writes one small file. */
const CHANGE: FakeStep = { do: 'write', path: 'assets/note.css', content: '/* a note */\n' };

function scriptFor(instructions: string): readonly FakeStep[] {
  if (instructions.includes('WAIT')) return [{ do: 'say', text: 'working' }, { do: 'wait', ms: 60_000 }, { do: 'finish', summary: 'done' }];
  if (instructions.includes('READ-OWN')) return [{ do: 'call', tool: 'read_upload', body: {} }, CHANGE, { do: 'finish', summary: 'read' }];
  if (instructions.includes('READ-FOREIGN')) {
    return [{ do: 'call', tool: 'read_upload', body: {} }, { do: 'call', tool: 'read_upload', body: { id: foreign.fileId } }, CHANGE, { do: 'finish', summary: 'read' }];
  }
  return [{ do: 'finish', summary: 'nothing to do' }];
}

const engine: BuildEngine = {
  name: 'main-studio-test',
  async run(input) {
    const fake = createFakeBuildEngine(scriptFor(input.instructions), { toolsUrl: `http://127.0.0.1:${String(toolsPort)}/tools` });
    const outcome = await fake.run(input);
    calls.push(...fake.calls.map((call) => ({ ...call, jobId: input.jobId })));
    return outcome;
  },
};

const workshops: WorkshopProvider = {
  name: 'scripted',
  create: (): Promise<Workshop> => Promise.resolve(new ScriptedWorkshop(`ws-${String((tokenOf += 1))}`)),
};

beforeAll(async () => {
  td = await createTestDatabase();
  // The program opens its own pools from the environment: point them at this file's database.
  process.env['PGDATABASE'] = td.name;
  await td.admin.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");
  toolsPort = await freePort();
  const config = loadConfig({
    APP_PORT: '0',
    STOREFRONT_PORT: '0',
    RELAY_PORT: '0',
    TOOLS_PORT: String(toolsPort),
    PUBLIC_SCHEME: 'http',
    MEDIA_DIR: `./var/test-media-${td.name}`,
    OPENROUTER_API_KEY: 'not-a-key',
    OPENROUTER_MODEL: 'test/pinned-model',
    FAL_API_KEY: 'not-a-key',
  });
  app = await startApplication(config, {
    studio: {
      seams: { engine, workshops, browser: QUIET_BROWSER, runner: { pollMs: 100, heartbeatMs: 300, retryDelayMs: 0 } },
      // Plain text needs no workshop; this stand-in answers anything else with a refusal.
      extractRunner: { run: () => Promise.resolve({ ok: false, reason: 'failed' }) },
    },
  });
  const bound = app.listeners.addresses();
  platformPort = bound.find((b) => b.name === 'app')?.port ?? 0;
  storefrontPort = bound.find((b) => b.name === 'storefront')?.port ?? 0;
}, 120_000);

afterAll(async () => {
  await app.stop();
  if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = SAVED_DATABASE;
  await td.drop();
});

interface Answer {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
}

function send(port: number, host: string, method: string, path: string, headers: Record<string, string>, body?: string | Buffer): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const call = httpRequest({ host: '127.0.0.1', port, method, path, headers: { ...headers, host } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined;
        }
        resolve({ status: res.statusCode ?? 0, body: parsed, text });
      });
    });
    call.on('error', reject);
    call.end(body);
  });
}

function field(value: unknown, ...keys: string[]): unknown {
  let here = value;
  for (const key of keys) {
    if (typeof here !== 'object' || here === null) return undefined;
    here = Reflect.get(here, key) as unknown;
  }
  return here;
}
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function api(token: string | undefined, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Answer> {
  const json = body !== undefined && !(body instanceof Buffer);
  return send(platformPort, 'arabfy.localhost', method, path, {
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    ...(json ? { 'content-type': 'application/json' } : {}),
    ...extra,
  }, json ? JSON.stringify(body) : (body as Buffer | undefined));
}

let seq = 0;
async function merchant(): Promise<{ token: string; email: string }> {
  seq += 1;
  const email = `studio-main-${String(seq)}-${crypto.randomUUID().slice(0, 6)}@example.com`;
  const registered = await api(undefined, 'POST', '/api/auth/register', { email, password: 'correct horse battery' });
  const token = str(field(registered.body, 'sessionToken'));
  if (token === '') throw new Error(`could not register: ${registered.text}`);
  await td.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE email = $1', [email]);
  return { token, email };
}

async function startedStore(token: string, themeId = 'souq'): Promise<string> {
  const answer = await api(token, 'POST', `/api/sanono/${themeId}/start`, {
    operationId: `op-${crypto.randomUUID()}`,
    storeName: { ar: 'متجر الورد', en: 'Rose Shop' },
    palette: { brand: '#1f1a17', accent: '#f2b84b' },
    fonts: { ar: STARTER_FONTS.ar[0], en: STARTER_FONTS.en[0] },
    hours: { ar: 'يوميًا ٩ ص - ١٠ م', en: 'Daily 9am - 10pm' },
    defaultLanguage: 'ar',
    country: 'SA',
    whatsapp: '0501234567',
  });
  const id = str(field(answer.body, 'project', 'projectId'));
  if (answer.status !== 201 && answer.status !== 200) throw new Error(`start failed ${String(answer.status)}: ${answer.text}`);
  return id;
}

async function stateOfLatestJob(storeId: string): Promise<string | undefined> {
  const r = await td.admin.query<{ state: string }>('SELECT state FROM build_jobs WHERE store_id = $1 ORDER BY created_at DESC LIMIT 1', [storeId]);
  return r.rows[0]?.state;
}

async function until(ask: () => Promise<boolean>, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await ask())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

describe('the studio in the running program', () => {
  it('opens the relay and the tool door beside the two core listeners', () => {
    expect(app.listeners.addresses().map((b) => b.name).toSorted()).toEqual(['app', 'relay', 'storefront', 'tools']);
  });

  it('lists the ready themes for the start form', async () => {
    const list = await api(undefined, 'GET', '/api/sanono');
    expect(list.status).toBe(200);
    const sections = field(list.body, 'sections');
    const ids = (Array.isArray(sections) ? sections : []).flatMap((section: unknown) => {
      const themes = field(section, 'themes');
      return Array.isArray(themes) ? themes.map((theme: unknown) => str(field(theme, 'id'))) : [];
    });
    expect(ids).toEqual(expect.arrayContaining(['souq', 'atelier', 'maison', 'volt', 'flora', 'mataam']));
  });

  it('starts a store from a ready theme, and its first version is published', async () => {
    const { token } = await merchant();
    const storeId = await startedStore(token);
    const rows = await td.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1', [storeId]);
    expect(rows.rows.map((r) => r.status)).toEqual(['published']);
  }, 120_000);

  it('serves a platform font from /_fonts on the stores listener', async () => {
    const slug = (STARTER_FONTS.en[0] ?? '').toLowerCase().replaceAll(/\s+/gu, '-');
    const css = await send(storefrontPort, 'rose.stores.localhost', 'GET', `/_fonts/${slug}.css`, {});
    expect(css.status).toBe(200);
    expect(css.text).toContain('@font-face');
    expect((await send(storefrontPort, 'rose.stores.localhost', 'GET', '/_fonts/..%2Fsecret.css', {})).status).toBe(404);
  });

  it('refuses a theme save while a build runs on the store (THM-19), and accepts it once the build is stopped', async () => {
    const { token } = await merchant();
    const storeId = await startedStore(token);
    const versions = await api(token, 'GET', `/api/projects/${storeId}/versions`);
    const versionId = str(field(versions.body, 'versions', '0', 'id'));
    expect(versionId).not.toBe('');

    const prompted = await api(token, 'POST', `/api/projects/${storeId}/prompt`, { text: 'WAIT please' });
    expect(prompted.status).toBe(202);
    await until(async () => (await stateOfLatestJob(storeId)) === 'running');

    const refused = await api(token, 'POST', `/api/projects/${storeId}/revert`, { versionId });
    expect(refused.status).toBe(409);
    expect(str(field(refused.body, 'error'))).toContain('يعمل الذكاء');
    const count = await td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM theme_versions WHERE store_id = $1', [storeId]);
    expect(count.rows[0]?.n).toBe('1');

    expect((await api(token, 'POST', `/api/projects/${storeId}/stop`)).status).toBe(200);
    await until(async () => (await stateOfLatestJob(storeId)) === 'cancelled');
    const accepted = await api(token, 'POST', `/api/projects/${storeId}/revert`, { versionId });
    expect(accepted.status).toBe(200);
  }, 180_000);

  it('lets a job read the file its merchant attached, and no other job', async () => {
    const owner = await merchant();
    const storeA = await startedStore(owner.token);
    const storeB = await startedStore(owner.token);

    const attached = await api(owner.token, 'POST', `/api/projects/${storeA}/attachments?name=menu.txt`, Buffer.from('قائمة الطعام: برجر لحم 25 ريال', 'utf8'), { 'content-type': 'text/plain' });
    expect(attached.status).toBe(200);
    const fileId = str(field(attached.body, 'file', 'id')) || str(field(attached.body, 'id'));
    expect(fileId).not.toBe('');
    foreign.fileId = fileId;

    expect((await api(owner.token, 'POST', `/api/projects/${storeA}/prompt`, { text: 'READ-OWN' })).status).toBe(202);
    await until(async () => (await stateOfLatestJob(storeA)) === 'succeeded');
    const own = calls.filter((c) => c.tool === 'read_upload');
    // The job is sent back once to look at its theme (spec 11.8), and the scripted engine reads again in that stretch.
    expect(own.length).toBeGreaterThanOrEqual(1);
    expect(own.every((c) => c.status === 200)).toBe(true);
    expect(JSON.stringify(own[0]?.json)).toContain('menu.txt');

    calls.length = 0;
    expect((await api(owner.token, 'POST', `/api/projects/${storeB}/prompt`, { text: 'READ-FOREIGN' })).status).toBe(202);
    await until(async () => (await stateOfLatestJob(storeB)) === 'succeeded');
    const other = calls.filter((c) => c.tool === 'read_upload');
    // One pair per stretch of the job: its own (empty) list answers, the other store's file never does.
    expect(other.length).toBeGreaterThanOrEqual(2);
    expect(other.length % 2).toBe(0);
    expect(other.map((c) => c.status)).toEqual(other.map((_, at) => (at % 2 === 0 ? 200 : 404)));
    expect(JSON.stringify(other[0]?.json)).not.toContain('menu.txt');
  }, 180_000);
});
