// The notifications module on Postgres, built once by the composition root: the consumer for the
// outbox dispatcher, the worker a timer runs, and the use cases behind the panel routes.
import type { Clock } from '../../../kernel/clock.ts';
import type { Database } from '../../../kernel/db/index.ts';
import type { EventConsumer } from '../../../kernel/events/index.ts';
import { contextOf } from '../application/context.ts';
import { createNotificationConsumer } from '../application/consumer.ts';
import type { Mailer } from '../application/ports.ts';
import { createNotificationsService, type NotificationsService } from '../application/service.ts';
import { createNotificationWorker, type NotificationWorker } from '../application/worker.ts';
import { createPostgresNotifications as repository } from './postgres-notifications.ts';
import { createPostgresSources } from './postgres-sources.ts';

export interface PostgresNotificationsDeps {
  readonly db: Database;
  readonly mailer: Mailer;
  readonly clock?: Clock;
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

export interface Notifications {
  /** Register on the outbox dispatcher: `dispatcher.register(notifications.consumer)`. */
  readonly consumer: EventConsumer;
  /** Run on a timer: `notifications.worker.runOnce()`. */
  readonly worker: NotificationWorker;
  readonly service: NotificationsService;
}

export function createPostgresNotifications(deps: PostgresNotificationsDeps): Notifications {
  const ctx = contextOf({
    db: deps.db,
    repository: repository(deps.db),
    sources: createPostgresSources(),
    mailer: deps.mailer,
    ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });
  return { consumer: createNotificationConsumer(ctx), worker: createNotificationWorker(ctx), service: createNotificationsService(ctx) };
}
