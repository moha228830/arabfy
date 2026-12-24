// SCL-15 (spec 18.1) for the mail worker: the mail leaves the program with no database transaction open and no row lock
// held, and two workers at once never send the same mail twice.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insideTransaction } from '../../src/kernel/db/index.ts';
import { createNotifyRig, type NotifyRig } from './kit.ts';

let rig: NotifyRig;
const insideWhenSent: boolean[] = [];

beforeAll(async () => {
  rig = await createNotifyRig();
  const send = rig.mailer.send.bind(rig.mailer);
  rig.mailer.send = async (mail) => {
    insideWhenSent.push(insideTransaction());
    await new Promise((resolve) => setTimeout(resolve, 150));
    return send(mail);
  };
});
afterAll(async () => {
  await rig.orders.catalog.stores.td.drop();
});

describe('the mail worker', () => {
  it('sends with no transaction open', async () => {
    await rig.place();
    await rig.pump();
    expect(rig.mailer.sent.length).toBeGreaterThan(0);
    expect(insideWhenSent.length).toBeGreaterThan(0);
    expect(insideWhenSent.every((inside) => !inside)).toBe(true);
  });

  it('sends a mail once when two workers run at the same moment', async () => {
    await rig.place();
    await rig.notifications.worker.remind();
    await rig.dispatcher.runOnce();
    const before = rig.mailer.sent.length;
    await Promise.all([rig.notifications.worker.sendDue(), rig.notifications.worker.sendDue()]);
    const sent = rig.mailer.sent.slice(before);
    expect(sent.length).toBeGreaterThan(0);
    expect(new Set(sent.map((mail) => mail.idempotencyKey)).size).toBe(sent.length);
  });
});
