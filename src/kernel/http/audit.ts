// The audit port (spec 15.1, PLT-2). Append-only by construction: it has no way
// to read, change or delete a line. Every line names who acted, by kind and id,
// and what they did as a route pattern, so no id of an order, no query and no
// body (personal data, spec 17) ever reaches it. The Postgres implementation
// comes with the audit table (SEC-13); until then main.ts logs the line.
import type { AuditActor, Scope } from '../actor.ts';

export type AuditOutcome = 'ok' | 'denied' | 'failed';

export interface AuditEntry extends AuditActor {
  /** The store acted in, when the request named one the actor holds. */
  readonly storeId?: string;
  /** The route pattern: `POST /v1/stores/:storeId/products`. */
  readonly action: string;
  readonly outcome: AuditOutcome;
  /** For a refusal: the scope the route needed. */
  readonly scope?: Scope;
  readonly status: number;
  readonly requestId: string;
  /** For a refusal or a failure: its stable code (`actor.not_own_draft`). Never a message, never a value. */
  readonly code?: string;
}

export interface AuditLog {
  append(entry: AuditEntry): Promise<void>;
}
