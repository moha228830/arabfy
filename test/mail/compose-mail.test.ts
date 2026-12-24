// MAIL_TRANSPORT moves the three mailers together (identity, notifications, content), and none of them lets a code, an
// address or a visitor's words into the log.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { composeMail } from '../../src/compose/mail.ts';
import { testProviders } from '../support/provider-calls.ts';
import { startFakeMail, type FakeMail } from './fake-mail-server.ts';

let fake: FakeMail;
beforeEach(async () => {
  fake = await startFakeMail();
});
afterEach(async () => {
  await fake.close();
});

const sent = (index = 0): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(fake.received[index]!.body);
  return typeof parsed === 'object' && parsed !== null ? Object.fromEntries(Object.entries(parsed)) : {};
};
const config = (): { transport: 'http'; url: string; key: string; from: string } => ({ transport: 'http', url: fake.url, key: 'secret-key-value', from: 'no-reply@arabfy.sawiha.net' });

describe('composeMail with http', () => {
  it('sends the confirmation code to the account address', async () => {
    const { confirmations } = composeMail(config(), () => undefined, testProviders());
    await confirmations.sendConfirmationCode({ to: 'merchant@example.com', code: '482913', expiresAt: new Date('2031-01-01T10:00:00Z') });
    expect(sent()['to']).toBe('merchant@example.com');
    expect(sent()['text']).toContain('482913');
    expect(sent()['from']).toBe('no-reply@arabfy.sawiha.net');
  });

  it('sends a notification as it was written, one attempt only (the outbox retries it)', async () => {
    fake.answer(503);
    const { notifications } = composeMail(config(), () => undefined, testProviders());
    await expect(notifications.send({ to: 'buyer@example.com', subject: 'طلبك 12', text: 'شكرًا', locale: 'ar', kind: 'new_order', idempotencyKey: 'k1' })).rejects.toThrow('HTTP 503');
    expect(fake.received).toHaveLength(1);
    expect(sent()).toMatchObject({ to: 'buyer@example.com', subject: 'طلبك 12', text: 'شكرًا' });
  });

  it('retries a code once when the provider has a bad moment', async () => {
    fake.answer(502, 200);
    const { confirmations } = composeMail(config(), () => undefined, testProviders());
    await confirmations.sendConfirmationCode({ to: 'merchant@example.com', code: '111222', expiresAt: new Date() });
    expect(fake.received).toHaveLength(2);
  });

  it('sends a store form notice to the store address, the subject on one line', async () => {
    const { forms } = composeMail(config(), () => undefined, testProviders());
    await forms.send({ to: 'owner@example.com', storeName: 'متجر\r\nBcc: x@y.co', submission: { kind: 'contact', name: 'Sara', email: 'sara@example.com', phone: '', message: 'Hello there' } });
    expect(sent()['to']).toBe('owner@example.com');
    expect(sent()['subject']).not.toMatch(/[\r\n]/u);
    expect(sent()['text']).toContain('Hello there');
  });

  it('logs no code, address, name or message while sending, or when sending fails', async () => {
    const log: string[] = [];
    const sink = (event: string, fields: Readonly<Record<string, unknown>>): void => void log.push(JSON.stringify({ event, fields }));
    fake.answer(500);
    const mail = composeMail(config(), sink, testProviders());
    await mail.confirmations.sendConfirmationCode({ to: 'merchant@example.com', code: '482913', expiresAt: new Date() }).catch(() => undefined);
    await mail.forms.send({ to: 'owner@example.com', storeName: 'Shop', submission: { kind: 'contact', name: 'Sara Private', email: 'sara@example.com', phone: '0501234567', message: 'private words' } }).catch(() => undefined);
    const all = log.join('\n');
    for (const secret of ['merchant@example.com', '482913', 'owner@example.com', 'Sara Private', 'sara@example.com', '0501234567', 'private words', 'secret-key-value']) expect(all).not.toContain(secret);
  });
});

describe('composeMail with log', () => {
  it('delivers nothing and logs who, never the code or the words', async () => {
    const log: string[] = [];
    const mail = composeMail({ transport: 'log' }, (event, fields) => void log.push(JSON.stringify({ event, fields })), testProviders());
    await mail.confirmations.sendConfirmationCode({ to: 'm@example.com', code: '482913', expiresAt: new Date() });
    expect(log.join('')).not.toContain('482913');
    expect(fake.received).toHaveLength(0);
  });
});
