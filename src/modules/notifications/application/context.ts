// What every notifications use case shares.
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { Database } from '../../../kernel/db/index.ts';
import { newId } from '../../../kernel/ids.ts';
import type { Mailer, NotificationsRepository, Sources } from './ports.ts';

export interface NotificationsDeps {
  readonly db: Pick<Database, 'withStore' | 'withPlatform'>;
  readonly repository: NotificationsRepository;
  readonly sources: Sources;
  readonly mailer: Mailer;
  readonly clock?: Clock;
  readonly newId?: () => string;
  /** Reports a mail that gave up; a code and ids only, never an address. */
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

export interface NotificationsContext {
  readonly db: Pick<Database, 'withStore' | 'withPlatform'>;
  readonly repository: NotificationsRepository;
  readonly sources: Sources;
  readonly mailer: Mailer;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly log: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

export function contextOf(deps: NotificationsDeps): NotificationsContext {
  return {
    db: deps.db,
    repository: deps.repository,
    sources: deps.sources,
    mailer: deps.mailer,
    clock: deps.clock ?? systemClock,
    newId: deps.newId ?? newId,
    log: deps.log ?? (() => undefined),
  };
}
