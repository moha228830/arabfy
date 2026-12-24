// OBS-3 (spec 18.1): the trace id, which is the request id, passes from the request into the event in the outbox, from
// there to the consumer, into the mail the consumer wrote, and from the mail to the provider call and its log line.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { buildServer } from '../../src/kernel/http/build-server.ts';
import { createHttpMailPost } from '../../src/kernel/mail/http-mail.ts';
import { createProviderCalls } from '../../src/kernel/providers/provider-calls.ts';
import { currentTraceId } from '../../src/kernel/request-scope.ts';
import { startFakeMail, type FakeMail } from '../mail/fake-mail-server.ts';
import { createNotifyRig, type NotifyRig } from '../notifications/kit.ts';

let rig: NotifyRig;
let fake: FakeMail;
const lines: { event: string; fields: Record<string, unknown> }[] = [];
const seenByConsumer: { readonly eventTrace: string | undefined; readonly ambient: string | undefined }[] = [];

beforeAll(async () => {
  rig = await createNotifyRig();
  fake = await startFakeMail();
  const providers = createProviderCalls({ clock: createFixedClock('2026-12-24T10:00:00Z'), log: (event, fields) => lines.push({ event, fields: { ...fields } }) });
  const post = createHttpMailPost({ url: fake.url, key: 'k', from: 'noreply@example.com', providers, timeoutMs: 2000 });
  rig.mailer.send = (mail) => post({ to: mail.to, subject: mail.subject, text: mail.text });
  rig.dispatcher.register({
    name: 'probe',
    delivery: 'every',
    handle: ({ event }) => {
      seenByConsumer.push({ eventTrace: event.traceId, ambient: currentTraceId() });
      return Promise.resolve();
    },
  });
});
afterAll(async () => {
  await fake.close();
  await rig.orders.catalog.stores.td.drop();
});

describe('one id from the request to the provider call', () => {
  it('carries the request id through the outbox, the consumer and the mail to the provider and its log line', async () => {
    const app = buildServer({ listener: 'app', telemetry: { begin: () => undefined, end: () => undefined } });
    app.post('/place-order', async () => {
      const placed = await rig.place();
      return { number: placed.number };
    });
    const trace = 'trace-from-the-client-0001';
    const answered = await app.inject({ method: 'POST', url: '/place-order', headers: { 'x-request-id': trace } });
    expect(answered.statusCode).toBe(200);
    expect(answered.headers['x-request-id']).toBe(trace);

    const events = await rig.orders.admin.query<{ trace_id: string | null }>('SELECT trace_id FROM outbox_events WHERE trace_id = $1', [trace]);
    expect(events.rows.length).toBeGreaterThan(0);

    await rig.dispatcher.runOnce();
    expect(seenByConsumer).toContainEqual({ eventTrace: trace, ambient: trace });
    const mails = await rig.orders.admin.query<{ trace_id: string | null }>('SELECT trace_id FROM notification_mails WHERE trace_id = $1', [trace]);
    expect(mails.rows.length).toBeGreaterThan(0);

    await rig.notifications.worker.sendDue();
    expect(fake.received.length).toBeGreaterThan(0);
    const calls = lines.filter((line) => line.event === 'provider.call');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((line) => line.fields['trace_id'] === trace && line.fields['provider'] === 'mail' && line.fields['outcome'] === 'ok')).toBe(true);
    await app.close();
  });

  it('keeps work that no request started apart: no trace, and nothing invented', async () => {
    seenByConsumer.length = 0;
    await rig.place();
    await rig.dispatcher.runOnce();
    expect(seenByConsumer.length).toBeGreaterThan(0);
    expect(seenByConsumer.every((seen) => seen.eventTrace === undefined && seen.ambient === undefined)).toBe(true);
  });
});
