// What the server runs on a timer (spec 14): look for reminders, then send what is due. Each is safe to
// run twice and from two processes at once.
import type { NotificationsContext } from './context.ts';
import { remind, type ReminderSummary } from './reminders.ts';
import { sendDue, type SendSummary } from './send.ts';

export interface NotificationWorker {
  /** Writes the reminders and overdue notices that are due now. */
  remind(): Promise<ReminderSummary>;
  /** Sends the mail that is due now. */
  sendDue(): Promise<SendSummary>;
  /** `remind` then `sendDue`: the one call a timer makes. */
  runOnce(): Promise<{ readonly reminders: ReminderSummary; readonly mail: SendSummary }>;
}

export function createNotificationWorker(ctx: NotificationsContext): NotificationWorker {
  return {
    remind: () => remind(ctx),
    sendDue: () => sendDue(ctx),
    async runOnce() {
      const reminders = await remind(ctx);
      return { reminders, mail: await sendDue(ctx) };
    },
  };
}
