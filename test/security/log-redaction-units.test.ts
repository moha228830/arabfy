// SEC-1, the parts (spec 17): the redaction every log line passes through, and each place that writes a line which could
// carry a request body or a shopper's fields. The end-to-end proof is log-redaction.test.ts; this file is the table
// of what each call site does with what it is given.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { logLine } from '../../src/compose/log.ts';
import { AppError } from '../../src/kernel/errors.ts';
import { redactingLogger } from '../../src/kernel/http/log-options.ts';
import { REDACTED, redactFields, safeError, scrubText } from '../../src/kernel/redact.ts';
import { createLogFormMailer } from '../../src/modules/content/infra/log-form-mailer.ts';
import { createLogMailSender } from '../../src/modules/identity/infra/log-mail-sender.ts';
import { createLogMailer } from '../../src/modules/notifications/infra/log-mailer.ts';
import type { RenderFailure } from '../../src/modules/themes/domain/render-types.ts';
import { captureLogs } from './log-capture.ts';
import { startHarness, storeHost, type Harness } from '../themes/storefront-kit.ts';

const PHONE = '0511122233';
const EMAIL = 'quiet.shopper@mail-example.org';
const ADDRESS = 'Hidden Alley 99 Block Z';
const NAME = 'Zubaida Hidden';
const dbError = (): Error => Object.assign(new Error(`invalid input syntax for type uuid: "${PHONE} ${ADDRESS}"`), { code: '22P02', detail: `Key (phone)=(${PHONE}) already exists for ${NAME}`, constraint: 'orders_phone_key', table: 'orders', where: ADDRESS });

describe('scrubText', () => {
  it.each([
    ['0511122233'], ['+966511122233'], ['+966 51 112 2233'], ['(051) 112-2233'], ['051.112.2233'], ['٠٥١١١٢٢٢٣٣'], ['۰۵۱۱۱۲۲۲۳۳'], ['call me on 0511122233 please'],
  ])('replaces the number in %s', (text) => {
    expect(scrubText(text)).not.toMatch(/\d{4}|[٠-٩]|[۰-۹]/u);
    expect(scrubText(text)).toContain('[phone]');
  });

  it('masks an email to its domain and keeps what is not personal: ids, dates, short numbers, paths', () => {
    expect(scrubText(`mail ${EMAIL} sent`)).toBe('mail ***@mail-example.org sent');
    const id = '0f0ada53-e845-44c1-8f3d-81e6cd2f1645';
    expect(scrubText(`order ${id} at 2026-12-20T15:49:12.732Z total 4500 x3 /app/node_modules/.pnpm/fastify@5.12.10/node_modules/fastify`)).toBe(
      `order ${id} at 2026-12-20T15:49:12.732Z total 4500 x3 /app/node_modules/.pnpm/fastify@5.12.10/node_modules/fastify`,
    );
  });

  it('cuts a very long text short', () => {
    expect(scrubText('a'.repeat(50_000)).length).toBeLessThanOrEqual(2000);
  });
});

describe('safeError', () => {
  it('keeps what an error is and where it came from, and never what it says', () => {
    const seen = JSON.stringify(safeError(dbError()));
    for (const secret of [PHONE, ADDRESS, NAME, 'invalid input syntax']) expect(seen).not.toContain(secret);
    expect(safeError(dbError())).toMatchObject({ type: 'Error', code: '22P02', constraint: 'orders_phone_key', table: 'orders' });
  });

  it('drops an application error\'s details, keeps its code and kind', () => {
    const error = new AppError('invalid', 'orders.phone_invalid', { details: { phone: PHONE, name: NAME } });
    expect(JSON.stringify(safeError(error))).not.toContain(PHONE);
    expect(safeError(error)).toMatchObject({ type: 'AppError', code: 'orders.phone_invalid', kind: 'invalid' });
  });

  it('refuses a code that is not a code', () => {
    expect(safeError(Object.assign(new Error('x'), { code: `bad ${PHONE}` }))).not.toHaveProperty('code');
    expect(safeError('a string with ' + PHONE)).toMatchObject({ type: 'string', message: 'string' });
  });
});

describe('redactFields', () => {
  it('replaces whole every field named like a person\'s, however deep, and in any case', () => {
    const out = JSON.stringify(
      redactFields({
        phone: PHONE, Mobile: PHONE, customer: { name: NAME, phone: PHONE }, order: { shipping_address: ADDRESS, shippingAddress: ADDRESS, line1: ADDRESS, notes: 'x', lines: [{ city: 'Secretville' }] },
        body: { a: 1 }, headers: { cookie: 'x' }, cookie: 'x', authorization: 'Bearer abc', password: 'p', token: 't', email: EMAIL, address: { line1: ADDRESS },
      }),
    );
    for (const secret of [PHONE, NAME, ADDRESS, 'Secretville', EMAIL, 'Bearer', '"p"']) expect(out).not.toContain(secret);
    expect(out).toContain(REDACTED);
  });

  it('keeps a network address where the field is the program\'s own, and redacts one that is not an address of a host', () => {
    expect(redactFields({ address: '127.0.0.1', port: 8080 })).toEqual({ address: '127.0.0.1', port: 8080 });
    expect(redactFields({ address: ADDRESS })).toEqual({ address: REDACTED });
  });

  it('finds a phone or an email in a field of any name', () => {
    const out = JSON.stringify(redactFields({ message: `ring ${PHONE}`, detail: { why: `for ${EMAIL}` }, list: [PHONE] }));
    expect(out).not.toContain(PHONE);
    expect(out).not.toContain('quiet.shopper');
  });

  it('writes an error as its kind, never its words, and survives odd values', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const out = redactFields({ err: dbError(), error: dbError(), at: new Date(0), big: 10n, buffer: Buffer.from(PHONE), socket: new Writable(), circular, fn: () => PHONE });
    const text = JSON.stringify(out);
    for (const secret of [PHONE, ADDRESS, NAME, 'invalid input']) expect(text).not.toContain(secret);
    expect(out['at']).toBe('1970-01-01T00:00:00.000Z');
    expect(out['big']).toBe('10');
  });
});

describe('logLine, the program\'s own lines', () => {
  it('writes no personal field it was handed', () => {
    const capture = captureLogs();
    try {
      logLine('probe', { customer: { name: NAME, phone: PHONE }, note: `to ${EMAIL}`, error: dbError(), line: PHONE, storeId: 'abc' });
    } finally {
      capture.stop();
    }
    const line = capture.lines().at(-1) ?? '';
    for (const secret of [PHONE, NAME, 'quiet.shopper', ADDRESS]) expect(line).not.toContain(secret);
    expect(JSON.parse(line)).toMatchObject({ event: 'probe', storeId: 'abc' });
  });

  it.each([
    ['the form mailer', (log: typeof logLine) => void createLogFormMailer(log).send({ to: 'owner@shop-example.com', storeName: NAME, submission: { kind: 'contact', name: NAME, phone: PHONE, email: EMAIL, message: ADDRESS } })],
    ['the notification mailer', (log: typeof logLine) => void createLogMailer(log).send({ to: EMAIL, kind: 'order_confirmed', subject: NAME, text: `${ADDRESS} ${PHONE}`, locale: 'en', idempotencyKey: 'k' })],
    ['the confirmation mailer', (log: typeof logLine) => void createLogMailSender(log).sendConfirmationCode({ to: EMAIL, code: '123456', expiresAt: new Date(0) })],
  ])('%s writes who a mail is for as a masked address, and nothing it says', (_name, send) => {
    const capture = captureLogs();
    try {
      send(logLine);
    } finally {
      capture.stop();
    }
    const text = capture.text();
    for (const secret of [PHONE, NAME, ADDRESS, 'quiet.shopper', '123456', 'owner@']) expect(text).not.toContain(secret);
    expect(text).toContain('"event":"mail.');
  });
});

async function logged(act: (app: ReturnType<typeof Fastify>) => void): Promise<string> {
  let out = '';
  const stream = new Writable({ write(chunk: Buffer, _enc, done) { out += chunk.toString(); done(); } });
  const app = Fastify({ logger: redactingLogger({ level: 'info', stream }) });
  act(app);
  await app.ready();
  await app.close();
  return out;
}

describe('the HTTP server\'s logger', () => {
  it('redacts the fields, the message and the error of every call, whatever way it is made', async () => {
    const out = await logged((app) => {
      app.log.error({ err: dbError(), body: { phone: PHONE }, customer: { name: NAME } }, `failed for ${PHONE} ${EMAIL}`);
      app.log.error(dbError());
      app.log.warn({ pageError: `${ADDRESS} ${PHONE}` }, 'page.error');
      app.log.info(PHONE);
    });
    for (const secret of [PHONE, NAME, 'quiet.shopper', 'invalid input', 'already exists']) expect(out).not.toContain(secret);
    expect(out).toContain('22P02');
    expect(out).toContain('page.error');
  });

  it('serializes an error a route throws without its words, through the real error path of Fastify', async () => {
    let out = '';
    const stream = new Writable({ write(chunk: Buffer, _enc, done) { out += chunk.toString(); done(); } });
    const app = Fastify({ logger: redactingLogger({ level: 'info', stream }) });
    app.get('/boom', () => {
      throw dbError();
    });
    await app.inject({ method: 'GET', url: '/boom' });
    await app.close();
    for (const secret of [PHONE, ADDRESS, 'invalid input']) expect(out).not.toContain(secret);
    expect(out).toContain('22P02');
  });

  it('leaves a logger object the caller built alone, and a server with no logger without one', () => {
    const own = { level: 'info', info: () => undefined, error: () => undefined, debug: () => undefined, fatal: () => undefined, warn: () => undefined, trace: () => undefined, silent: () => undefined, child: () => own };
    expect(redactingLogger(own)).toBe(own);
    expect(redactingLogger(undefined)).toBe(false);
    expect(redactingLogger(false)).toBe(false);
  });
});

describe('the storefront\'s own log lines', () => {
  let h: Harness;
  let forced: RenderFailure | Error | undefined;
  beforeAll(async () => {
    h = await startHarness({
      wrapRenderer: (real) => ({
        render: async (request) => {
          if (forced instanceof Error) throw forced;
          return forced === undefined ? real.render(request) : { ok: false, failure: forced, ms: 1 };
        },
        close: () => real.close(),
      }),
    });
    await h.seedLiveStore('alpha-shop');
  });
  afterAll(async () => {
    await h.close();
  });

  it('logs a failed render as its kind: a database failure without the words of the database', async () => {
    forced = { kind: 'data', message: `invalid input syntax for type uuid: "${PHONE} ${ADDRESS}"` };
    const res = await h.get(storeHost('alpha-shop'), '/');
    expect(res.statusCode).toBe(500);
    const text = JSON.stringify(h.calls.logged.at(-1));
    expect(text).toContain('storefront.render_failed');
    for (const secret of [PHONE, ADDRESS, 'invalid input']) expect(text).not.toContain(secret);
  });

  it('logs an error the page threw as its name, not its message', async () => {
    forced = dbError();
    const res = await h.get(storeHost('alpha-shop'), '/');
    expect(res.statusCode).toBe(500);
    const text = JSON.stringify(h.calls.logged.at(-1));
    expect(text).toContain('storefront.failed');
    for (const secret of [PHONE, ADDRESS, NAME, 'invalid input']) expect(text).not.toContain(secret);
    forced = undefined;
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

describe('no call site writes an error\'s words', () => {
  it('has no log call in src/ that passes an error\'s message, stack or a request body', () => {
    const call = /(logLine\(|\.log\.(?:error|warn|info|debug)\(|deps\.log\.error\(|\blog\(')/u;
    const offences: string[] = [];
    for (const file of sources(join(import.meta.dirname, '../../src'))) {
      readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
        if (!call.test(line) || line.trimStart().startsWith('//')) return;
        if (/\.message\b|\.stack\b|request\.body|\.query\b|\bbody:/u.test(line)) offences.push(`${file}:${String(index + 1)}: ${line.trim()}`);
      });
    }
    // `start.failed` writes why the program could not start: a settings error, written before any request exists.
    expect(offences.filter((o) => !o.includes('start.failed'))).toEqual([]);
  }, 180_000);
});
