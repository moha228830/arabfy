// The Mailer of development and tests, and the default until the owner picks a provider: it writes that a
// mail was due, to which address and of which kind, and never what it says. It delivers nothing. main.ts
// names the transport (MAIL_TRANSPORT) with the identity and content mailers, so one switch moves all three.
import type { Mailer } from '../application/ports.ts';

export type MailerLog = (event: string, fields: Readonly<Record<string, unknown>>) => void;

export function createLogMailer(log: MailerLog): Mailer {
  return {
    send(mail) {
      log('mail.notification', { to: mail.to, kind: mail.kind });
      return Promise.resolve();
    },
  };
}
