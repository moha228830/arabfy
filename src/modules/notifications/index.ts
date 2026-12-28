// The notifications module's public surface (spec 14): mail from events and the merchant's panel
// notices. Postgres lives in infra/ and is built in the composition root, which registers the consumer
// on the outbox dispatcher and runs the worker on a timer.
export { createNotificationConsumer, CONSUMER_NAME, HANDLED_TYPES } from './application/consumer.ts';
export { createNotificationsService } from './application/service.ts';
export type { ListInput, NotificationPage, NotificationView, NotificationsService } from './application/service.ts';
export { createNotificationWorker } from './application/worker.ts';
export type { NotificationWorker } from './application/worker.ts';
export type { SendSummary } from './application/send.ts';
export type { ReminderSummary } from './application/reminders.ts';
export { contextOf as createNotificationsContext } from './application/context.ts';
export type { NotificationsContext, NotificationsDeps } from './application/context.ts';
export type { Mailer, NotificationsRepository, OutgoingMail, Sources } from './application/ports.ts';
export { renderMail } from './domain/templates.ts';
export { panelMessage } from './domain/panel-text.ts';
export { MAIL_KINDS, PANEL_KINDS } from './domain/types.ts';
export type { Locale, MailKind, MailParams, PanelKind, PanelParams } from './domain/types.ts';
// The channel seam (spec 18.16): messages about an order on WhatsApp.
export { createWhatsappChannel, MAX_MESSAGE_ATTEMPTS, MESSAGES_PER_HOUR, messageBackoff } from './application/whatsapp.ts';
export type { WhatsappChannel, WhatsappDeps } from './application/whatsapp.ts';
export { MESSAGE_KINDS } from './application/whatsapp-ports.ts';
export type { MessageKind, MessageOutcome, MessageParam, MessageSender, MessageStore, OutgoingMessage, SenderDirectory, SendResult, StoreRunner, WhatsappTemplate } from './application/whatsapp-ports.ts';
