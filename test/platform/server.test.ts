// The one server every route lives in (spec 5, 15, 17): how errors are shaped on
// /v1 and /api, what a 5xx may say, the request id, the security headers, the
// body limit, and the rule that a route cannot exist without a declaration.
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError, type ErrorKind } from '../../src/kernel/errors.ts';
import { parseInput } from '../../src/kernel/http/validate.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { RouteRegistry } from '../../src/kernel/http/routes.ts';
import { createHttpServer } from '../../src/kernel/http/server.ts';
import { ACCOUNT_A, FakeAuthenticator, FakeStoreActors, MemoryAudit, createFixture, type Fixture } from '../support/http-fixture.ts';

const open: Fixture[] = [];
afterEach(async () => {
  while (open.length > 0) await open.pop()?.server.close();
});

async function serverWith(options: Parameters<typeof createFixture>[0] = {}): Promise<Fixture> {
  const fx = await createFixture({ bare: true, ...options });
  open.push(fx);
  return fx;
}


const KIND_PARAMS = z.object({ kind: z.enum(['invalid', 'unauthenticated', 'forbidden', 'not_found', 'conflict', 'limit', 'unavailable', 'internal']) });
const KINDS: readonly [ErrorKind, number][] = [
  ['invalid', 400],
  ['unauthenticated', 401],
  ['forbidden', 403],
  ['not_found', 404],
  ['conflict', 409],
  ['limit', 429],
  ['unavailable', 503],
  ['internal', 500],
];

async function throwing(): Promise<Fixture> {
  return serverWith({
    extra: [
      (routes) => {
        routes.get('/v1/fail/:kind', { kind: 'public' }, (call) => {
          const { kind } = KIND_PARAMS.parse(call.request.params);
          throw new AppError(kind, 'thing.failed', { details: { field: 'title' } });
        });
        routes.get('/api/fail', { kind: 'public' }, () => {
          throw new AppError('conflict', 'thing.failed');
        });
        routes.get('/v1/boom', { kind: 'public' }, () => {
          throw new Error('password=hunter2 at postgres://admin:secret@db/arabfy');
        });
        routes.get('/api/boom', { kind: 'public' }, () => {
          throw new Error('password=hunter2 at postgres://admin:secret@db/arabfy');
        });
        routes.post('/v1/echo', { kind: 'public' }, (call) => call.request.body);
        routes.post('/v1/small', { kind: 'public' }, () => ({ ok: true }));
      },
    ],
  });
}

describe('errors on /v1', () => {
  it.each(KINDS)('maps the kind %s to %i with { code, message, details? }', async (kind, status) => {
    const fx = await throwing();
    const response = await fx.server.app.inject({ method: 'GET', url: `/v1/fail/${kind}`, headers: { 'accept-language': 'en' } });
    expect(response.statusCode).toBe(status);
    const body = response.json<Record<string, unknown>>();
    if (status >= 500 && kind === 'internal') {
      expect(body).toEqual({ code: 'internal_error', message: expect.any(String) });
    } else if (status === 503) {
      expect(body).toEqual({ code: 'thing.failed', message: expect.any(String) });
    } else {
      expect(body).toEqual({ code: 'thing.failed', message: expect.any(String), details: { field: 'title' } });
    }
  });

  it('writes the message in the language the caller asked for, from the translation port', async () => {
    const messages = createMessageCatalog({
      ar: { 'thing.failed': 'فشل الشيء', 'error.conflict': 'تعارض' },
      en: { 'thing.failed': 'The thing failed', 'error.conflict': 'Conflict' },
    });
    const fx = await serverWith({ server: { messages }, extra: [(routes) => routes.get('/v1/f', { kind: 'public' }, () => { throw new AppError('conflict', 'thing.failed'); })] });
    const ask = (language: string | undefined) =>
      fx.server.app.inject({ method: 'GET', url: '/v1/f', headers: language === undefined ? {} : { 'accept-language': language } });
    expect((await ask('en-US,en;q=0.9')).json()).toMatchObject({ message: 'The thing failed' });
    expect((await ask('ar-EG,ar;q=0.9,en;q=0.5')).json()).toMatchObject({ message: 'فشل الشيء' });
    expect((await ask('fr')).json()).toMatchObject({ message: 'فشل الشيء' });
    expect((await ask(undefined)).json()).toMatchObject({ message: 'فشل الشيء' });
    expect((await ask('en;q=0.3, ar;q=0.8')).json()).toMatchObject({ message: 'فشل الشيء' });
  });

  it('falls back to the kind, then to the code, when a code has no translation', async () => {
    const messages = createMessageCatalog({ ar: { 'error.conflict': 'تعارض' }, en: { 'error.conflict': 'Conflict' } });
    const fx = await serverWith({ server: { messages }, extra: [(routes) => {
      routes.get('/v1/a', { kind: 'public' }, () => { throw new AppError('conflict', 'untranslated.code'); });
      routes.get('/v1/b', { kind: 'public' }, () => { throw new AppError('not_found', 'untranslated.code'); });
    }] });
    expect((await fx.server.app.inject({ method: 'GET', url: '/v1/a', headers: { 'accept-language': 'en' } })).json()).toMatchObject({ message: 'Conflict' });
    expect((await fx.server.app.inject({ method: 'GET', url: '/v1/b', headers: { 'accept-language': 'en' } })).json()).toMatchObject({ message: 'untranslated.code' });
  });

  it('never leaks the words of an unexpected error', async () => {
    const fx = await throwing();
    const response = await fx.server.app.inject({ method: 'GET', url: '/v1/boom' });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toMatch(/hunter2|postgres|secret|password|at /u);
    expect(response.json()).toMatchObject({ code: 'internal_error' });
  });

  it('answers an unknown path as 404 in the same shape', async () => {
    const fx = await throwing();
    const response = await fx.server.app.inject({ method: 'GET', url: '/v1/nothing/here' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'route.not_found' });
  });
});

describe('errors on /api', () => {
  it('are { error } with the message in the caller language, and nothing else', async () => {
    const fx = await throwing();
    const response = await fx.server.app.inject({ method: 'GET', url: '/api/fail', headers: { 'accept-language': 'en' } });
    expect(response.statusCode).toBe(409);
    const body = response.json<Record<string, unknown>>();
    expect(Object.keys(body)).toEqual(['error']);
    expect(typeof body['error']).toBe('string');
  });

  it('never leaks the words of an unexpected error either', async () => {
    const fx = await throwing();
    const response = await fx.server.app.inject({ method: 'GET', url: '/api/boom' });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toMatch(/hunter2|postgres|secret/u);
    expect(Object.keys(response.json<Record<string, unknown>>())).toEqual(['error']);
  });

  it('answers an unknown path as 404 in the nobel shape', async () => {
    const fx = await throwing();
    const response = await fx.server.app.inject({ method: 'GET', url: '/api/nothing' });
    expect(response.statusCode).toBe(404);
    expect(Object.keys(response.json<Record<string, unknown>>())).toEqual(['error']);
  });
});

describe('the request', () => {
  it('carries a request id on every answer, success or failure, and keeps a sane one the caller sent', async () => {
    const fx = await throwing();
    const ok = await fx.server.app.inject({ method: 'POST', url: '/v1/small', payload: {} });
    expect(ok.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
    const failed = await fx.server.app.inject({ method: 'GET', url: '/v1/boom' });
    expect(failed.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
    const kept = await fx.server.app.inject({ method: 'GET', url: '/v1/fail/conflict', headers: { 'x-request-id': 'req-1234abcd' } });
    expect(kept.headers['x-request-id']).toBe('req-1234abcd');
    const replaced = await fx.server.app.inject({ method: 'GET', url: '/v1/fail/conflict', headers: { 'x-request-id': 'bad id\twith spaces <script>' } });
    expect(replaced.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('says what it is and who may frame it, on success and on failure', async () => {
    const fx = await throwing();
    for (const url of ['/v1/fail/conflict', '/v1/boom', '/api/fail', '/v1/nothing']) {
      const response = await fx.server.app.inject({ method: 'GET', url });
      expect(response.headers['x-content-type-options'], url).toBe('nosniff');
      expect(response.headers['referrer-policy'], url).toBe('no-referrer');
      expect(response.headers['strict-transport-security'], url).toMatch(/max-age=\d+/u);
      expect(response.headers['content-security-policy'], url).toMatch(/frame-ancestors 'none'/u);
      expect(response.headers['cache-control'], url).toBe('no-store');
    }
  });

  it('refuses a body over the limit with 413 in the shape of the surface', async () => {
    const fx = await serverWith({
      server: { bodyLimitBytes: 1024 },
      extra: [(routes) => {
        routes.post('/v1/echo', { kind: 'public' }, (call) => call.request.body);
        routes.post('/api/echo', { kind: 'public' }, (call) => call.request.body);
      }],
    });
    const big = { text: 'x'.repeat(2000) };
    const v1 = await fx.server.app.inject({ method: 'POST', url: '/v1/echo', payload: big });
    expect(v1.statusCode).toBe(413);
    expect(v1.json()).toMatchObject({ code: 'request.too_large' });
    const api = await fx.server.app.inject({ method: 'POST', url: '/api/echo', payload: big });
    expect(api.statusCode).toBe(413);
    expect(Object.keys(api.json<Record<string, unknown>>())).toEqual(['error']);
    expect((await fx.server.app.inject({ method: 'POST', url: '/v1/echo', payload: { text: 'small' } })).statusCode).toBe(200);
  });

  it('lets one route declare a larger limit than the server default', async () => {
    const fx = await serverWith({
      server: { bodyLimitBytes: 1024 },
      extra: [(routes) => routes.post('/v1/upload', { kind: 'public' }, () => ({ ok: true }), { bodyLimit: 10_000 })],
    });
    const response = await fx.server.app.inject({ method: 'POST', url: '/v1/upload', payload: { text: 'x'.repeat(5000) } });
    expect(response.statusCode).toBe(200);
  });

  it('answers a body that is not JSON as 400, and a wrong content type as 415', async () => {
    const fx = await throwing();
    const bad = await fx.server.app.inject({ method: 'POST', url: '/v1/echo', headers: { 'content-type': 'application/json' }, payload: '{"a":' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'request.invalid' });
    const wrong = await fx.server.app.inject({ method: 'POST', url: '/v1/echo', headers: { 'content-type': 'text/xml' }, payload: '<a/>' });
    expect(wrong.statusCode).toBe(415);
    expect(wrong.json()).toMatchObject({ code: 'request.unsupported_media_type' });
  });

  it('turns input that fails its schema into a 400 with the paths, never the values', () => {
    const schema = z.object({ title: z.string().min(3) });
    expect(parseInput(schema, { title: 'okay' })).toEqual({ title: 'okay' });
    try {
      parseInput(schema, { title: 'x' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ kind: 'invalid', code: 'request.invalid', details: { issues: [{ path: 'title', code: 'too_small' }] } });
      expect(JSON.stringify(error)).not.toContain('"x"');
    }
  });

  it('hands a store route the principal and the actor, and a principal route the principal', async () => {
    const fx = await createFixture();
    open.push(fx);
    const token = fx.login(ACCOUNT_A);
    const response = await fx.server.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${token}` } });
    expect(response.json()).toMatchObject({ ok: true, id: ACCOUNT_A.id });
  });
});

describe('a route and its declaration', () => {
  it('cannot be registered on the app without one', async () => {
    const server = createHttpServer({
      authenticator: new FakeAuthenticator(),
      storeActors: new FakeStoreActors(),
      audit: new MemoryAudit(),
      messages: createMessageCatalog(KERNEL_MESSAGES),
    });
    expect(() => server.app.get('/v1/sneaky', () => 'x')).toThrow(/declar/u);
    expect(() => server.app.route({ method: ['GET', 'POST'], url: '/v1/sneaky2', handler: () => 'x' })).toThrow(/declar/u);
    await server.register((routes) => routes.get('/v1/fine', { kind: 'public' }, () => 'x'));
    await server.ready();
    const response = await server.app.inject({ method: 'GET', url: '/v1/sneaky' });
    expect(response.statusCode).toBe(404);
    await server.close();
  });

  it('is refused when its path breaks the registry rules', () => {
    const registry = new RouteRegistry();
    const store = { kind: 'store', scope: 'read_products', storeParam: 'storeId' } as const;
    expect(() => registry.declare({ method: 'GET', path: 'v1/x', access: { kind: 'public' } })).toThrow(/start with/u);
    expect(() => registry.declare({ method: 'GET', path: '/v1/stores/:id/x', access: store })).toThrow(/storeParam/u);
    expect(() => registry.declare({ method: 'GET', path: '/dashboard', access: { kind: 'principal' } })).toThrow(/public/u);
    expect(() => registry.declare({ method: 'GET', path: '/v1/x', access: { kind: 'public' } })).not.toThrow();
    expect(() => registry.declare({ method: 'GET', path: '/v1/x', access: { kind: 'public' } })).toThrow(/twice|already/u);
    expect(registry.list().map((r) => r.key)).toEqual(['GET /v1/x']);
  });
});
