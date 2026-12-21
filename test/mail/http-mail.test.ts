// The HTTP mail transport (trial deploy): the wire format is the one Sawiha's sender speaks, so the same provider account
// works: POST JSON {from, to, subject, text} with a bearer key. A failure says the status or the reason and never an address.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHttpMailPost, isMailbox } from '../../src/kernel/mail/http-mail.ts';
import { startFakeMail, type FakeMail } from './fake-mail-server.ts';

let fake: FakeMail;
beforeEach(async () => {
  fake = await startFakeMail();
});
afterEach(async () => {
  await fake.close();
});

const MAIL = { to: 'buyer@example.com', subject: 'Order 12', text: 'Thanks\nfor your order' } as const;
const lines = (): { event: string; fields: Record<string, unknown> }[] => [];
const failure = async (attempt: Promise<unknown>): Promise<Error> => {
  try {
    await attempt;
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('expected a failure');
};
const parse = (body: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(body);
  return typeof parsed === 'object' && parsed !== null ? Object.fromEntries(Object.entries(parsed)) : {};
};

describe('the HTTP mail transport', () => {
  it('posts {from, to, subject, text} as JSON with the bearer key', async () => {
    const post = createHttpMailPost({ url: fake.url, key: 'k-123', from: 'no-reply@arabfy.sawiha.net' });
    await post(MAIL);
    expect(fake.received).toHaveLength(1);
    const call = fake.received[0]!;
    expect(call.method).toBe('POST');
    expect(call.url).toBe('/send');
    expect(call.headers['content-type']).toBe('application/json');
    expect(call.headers['authorization']).toBe('Bearer k-123');
    expect(parse(call.body)).toEqual({ from: 'no-reply@arabfy.sawiha.net', to: 'buyer@example.com', subject: 'Order 12', text: 'Thanks\nfor your order' });
  });

  it('refuses a recipient that is not one plain mailbox, and a subject cannot carry a line break', async () => {
    const post = createHttpMailPost({ url: fake.url, key: 'k', from: 'a@b.co' });
    for (const to of ['a@b.co\r\nBcc: x@y.co', 'a@b.co, c@d.co', 'Name <a@b.co>', '', 'nobody']) {
      await expect(post({ ...MAIL, to })).rejects.toThrow(/recipient/u);
    }
    await post({ ...MAIL, subject: 'Hi\r\nBcc: evil@example.com\u2028x' });
    const sent = parse(fake.received[0]!.body);
    expect(String(sent['subject'])).not.toMatch(/[\r\n\u2028]/u);
    expect(fake.received).toHaveLength(1);
  });

  it('fails on a non-2xx answer with the status only, and tries once when it was told to', async () => {
    fake.answer(400);
    const post = createHttpMailPost({ url: fake.url, key: 'k', from: 'a@b.co', attempts: 1 });
    const error = await failure(post(MAIL));
    
    expect(error.message).toBe('mail provider answered HTTP 400');
    expect(fake.received).toHaveLength(1);
  });

  it('retries a 5xx or 429 up to the attempts it was given, and never a 4xx', async () => {
    fake.answer(503, 429, 200);
    const log = lines();
    const post = createHttpMailPost({ url: fake.url, key: 'k', from: 'a@b.co', attempts: 3, retryDelayMs: 1, log: (event, fields) => log.push({ event, fields }) });
    await post(MAIL);
    expect(fake.received).toHaveLength(3);
    expect(log.map((l) => l.event)).toEqual(['mail.http_retry', 'mail.http_retry']);
    fake.received.length = 0;
    fake.answer(500);
    await expect(createHttpMailPost({ url: fake.url, key: 'k', from: 'a@b.co', attempts: 2, retryDelayMs: 1 })(MAIL)).rejects.toThrow('HTTP 500');
    expect(fake.received).toHaveLength(2);
    fake.received.length = 0;
    fake.answer(422);
    await expect(createHttpMailPost({ url: fake.url, key: 'k', from: 'a@b.co', attempts: 3, retryDelayMs: 1 })(MAIL)).rejects.toThrow('HTTP 422');
    expect(fake.received).toHaveLength(1);
  });

  it('gives up at the timeout, and does not resend a request whose outcome is unknown', async () => {
    fake.answer('hang');
    const post = createHttpMailPost({ url: fake.url, key: 'k', from: 'a@b.co', attempts: 3, timeoutMs: 80, retryDelayMs: 1 });
    const started = Date.now();
    await expect(post(MAIL)).rejects.toThrow('mail provider timed out');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(fake.received).toHaveLength(1);
  });

  it('does not follow a redirect (the key would travel with it)', async () => {
    fake.answer('redirect');
    await expect(createHttpMailPost({ url: fake.url, key: 'k', from: 'a@b.co', attempts: 1 })(MAIL)).rejects.toThrow(/mail provider/u);
    expect(fake.received).toHaveLength(1);
  });

  it('retries a refused connection and then names the reason without the address', async () => {
    const closed = fake.url;
    await fake.close();
    const log = lines();
    const post = createHttpMailPost({ url: closed, key: 'secret-key-value', from: 'a@b.co', attempts: 2, retryDelayMs: 1, log: (event, fields) => log.push({ event, fields }) });
    const error = await failure(post(MAIL));
    expect(error.message).toBe('mail provider unreachable');
    expect(log).toHaveLength(1);
    fake = await startFakeMail();
  });

  it('writes no address, body, subject or key to the log or to an error, whatever the provider echoes', async () => {
    const log = lines();
    const sink = (event: string, fields: Record<string, unknown>): void => void log.push({ event, fields });
    fake.answer(503, 500);
    const post = createHttpMailPost({ url: fake.url, key: 'secret-key-value', from: 'a@b.co', attempts: 2, retryDelayMs: 1, log: sink });
    const error = await failure(post({ to: 'buyer@example.com', subject: 'Private subject', text: 'Private body 123456' }));
    const everything = JSON.stringify([log, error.message, error.stack?.split('\n')[0]]);
    for (const secret of ['buyer@example.com', 'Private subject', 'Private body', '123456', 'secret-key-value', 'secret-echo']) expect(everything).not.toContain(secret);
    expect(log.length).toBeGreaterThan(0);
  });
});

describe('isMailbox', () => {
  it('accepts one plain mailbox only', () => {
    expect(isMailbox('no-reply@arabfy.sawiha.net')).toBe(true);
    for (const bad of ['', 'a@b', 'a@b.co\n', 'a b@c.co', '<a@b.co>', 'A <a@b.co>', 'a@b.co,c@d.co', 'a@@b.co', 'a@b.c0m', `${'x'.repeat(65)}@b.co`]) expect(isMailbox(bad), bad).toBe(false);
  });
});
