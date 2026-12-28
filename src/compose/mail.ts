// How mail leaves the program (MAIL_TRANSPORT): the one place the three mailers are chosen, so one switch moves identity mail
// (the confirmation code), notification mail (the outbox's) and content mail (a store's form notices) together.
//   log   writes who a mail was for and what kind, never what it says; delivers nothing.
//   http  posts to the provider (src/kernel/mail/http-mail.ts).
// The outbox retries a failed notification itself, so the notification mailer makes one attempt; the other two have no
// outbox behind them and make two.
import type { MailConfig } from '../config.ts';
import { createHttpMailPost, type HttpMailPost, type MailPost, type MailTraceLog } from '../kernel/mail/http-mail.ts';
import type { ProviderCalls } from '../kernel/providers/provider-calls.ts';
import type { FormMailer } from '../modules/content/index.ts';
import type { GiftCardMail } from '../modules/giftcards/index.ts';
import { createLogFormMailer } from '../modules/content/infra/log-form-mailer.ts';
import type { MailSender } from '../modules/identity/index.ts';
import { createLogMailSender } from '../modules/identity/infra/log-mail-sender.ts';
import type { Mailer } from '../modules/notifications/index.ts';
import { createLogMailer } from '../modules/notifications/infra/log-mailer.ts';

export interface Mailers {
  readonly confirmations: MailSender;
  readonly notifications: Mailer;
  readonly forms: FormMailer;
  /** A bought gift card to its buyer (spec 18.14). The text holds the code: it is never logged. */
  readonly gifts: GiftCardMail;
  /** Campaign mail and review invitations (spec 18.15): one attempt; their own rows are the outbox. */
  readonly marketing: { send(mail: MailPost): Promise<void> };
}

const KIND_WORDS: Readonly<Record<string, string>> = { contact: 'رسالة تواصل', newsletter: 'اشتراك في النشرة' };


export function composeMail(config: MailConfig, log: MailTraceLog, providers: ProviderCalls, fetchImpl?: typeof fetch): Mailers {
  if (config.transport === 'log') {
    return { confirmations: createLogMailSender(log), notifications: createLogMailer(log), forms: createLogFormMailer(log), gifts: { send: (mail) => Promise.resolve(log('mail.gift_card', { to: mail.to })) }, marketing: { send: () => Promise.resolve(log('mail.marketing', {})) } };
  }
  const make = (attempts: number): HttpMailPost => createHttpMailPost({ url: config.url, key: config.key, from: config.from, attempts, log, providers, ...(fetchImpl === undefined ? {} : { fetchImpl }) });
  const once = make(1);
  const twice = make(2);
  return {
    confirmations: {
      sendConfirmationCode: (message) =>
        twice({
          to: message.to,
          subject: 'رمز تأكيد بريدك في عربفاي / Your Arabfy confirmation code',
          text: `رمز التأكيد: ${message.code}\nينتهي ${message.expiresAt.toISOString()}\nإن لم تطلبه فتجاهل هذه الرسالة.\n\nYour confirmation code: ${message.code}\nIt expires ${message.expiresAt.toISOString()}. If you did not ask for it, ignore this message.\n`,
        }),
    },
    notifications: { send: (mail) => once({ to: mail.to, subject: mail.subject, text: mail.text }) },
    gifts: { send: (mail) => once({ to: mail.to, subject: mail.subject, text: mail.text }) },
    marketing: { send: once },
    forms: {
      send: (mail) => {
        const { submission } = mail;
        const lines = [`${KIND_WORDS[submission.kind] ?? 'رسالة'} من متجرك «${mail.storeName}»`, '', `الاسم: ${submission.name}`, `البريد: ${submission.email}`, ...(submission.phone === '' ? [] : [`الجوال: ${submission.phone}`]), '', submission.message];
        return twice({ to: mail.to, subject: `${KIND_WORDS[submission.kind] ?? 'رسالة'} جديدة: ${mail.storeName}`, text: lines.join('\n') });
      },
    },
  };
}
