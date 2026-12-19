// The MailSender of development and tests: it writes who a confirmation was for
// and never the code, so no log can be used to confirm an address. It delivers
// nothing. The real provider is the platform's later work (m7); main.ts names the
// transport (MAIL_TRANSPORT) so a deployment cannot silently run on this one.
import type { MailSender } from '../application/ports.ts';

export type MailLog = (event: string, fields: Readonly<Record<string, unknown>>) => void;

export function createLogMailSender(log: MailLog): MailSender {
  return {
    sendConfirmationCode(message) {
      log('mail.confirmation', { to: message.to });
      return Promise.resolve();
    },
  };
}
