// The FormMailer of development and tests: it writes that a notice was due and
// to which address, and never what the visitor wrote. It delivers nothing. The
// real provider is the platform's later work (m7); main.ts names the transport
// together with the identity module's, so one switch moves both.
import type { FormMailer } from '../application/ports.ts';

export type FormMailLog = (event: string, fields: Readonly<Record<string, unknown>>) => void;

export function createLogFormMailer(log: FormMailLog): FormMailer {
  return {
    send(mail) {
      log('mail.form_message', { to: mail.to, kind: mail.submission.kind });
      return Promise.resolve();
    },
  };
}
