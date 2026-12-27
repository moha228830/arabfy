// What the developers module asks of the outside (spec 18.12): the key rows, the endpoint and delivery rows, the secret
// vault, and the resource a delivery shows.
import type { Scope } from '../../../kernel/actor.ts';
import type { ConsumerContext } from '../../../kernel/events/index.ts';

export interface KeyRow {
  readonly id: string;
  readonly storeId: string;
  readonly publicId: string;
  readonly name: string;
  readonly scopes: readonly Scope[];
  readonly createdAt: Date;
  readonly expiresAt: Date | undefined;
  readonly revokedAt: Date | undefined;
  readonly lastUsedAt: Date | undefined;
}

export interface NewKeyRow {
  readonly id: string;
  readonly publicId: string;
  readonly hash: Buffer;
  readonly name: string;
  readonly scopes: readonly Scope[];
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly expiresAt: Date | undefined;
}

export interface KeyRepository {
  list(storeId: string): Promise<readonly KeyRow[]>;
  insert(storeId: string, row: NewKeyRow): Promise<void>;
  /** False when the store has no such key. Revoking a revoked key is a success. */
  revoke(storeId: string, keyId: string, at: Date): Promise<boolean>;
  /** Across stores: the key with this public id and the hash of its token. */
  findByPublicId(publicId: string): Promise<(KeyRow & { readonly hash: Buffer }) | undefined>;
  /** Writes `lastUsedAt` when it is older than `before`. */
  touch(storeId: string, keyId: string, at: Date, before: Date): Promise<void>;
}

export interface EndpointRow {
  readonly id: string;
  readonly url: string;
  readonly topics: readonly string[];
  readonly enabled: boolean;
  readonly disabledReason: string | undefined;
  readonly consecutiveFailures: number;
  readonly previousSecretExpiresAt: Date | undefined;
  readonly createdAt: Date;
}

export type DeliveryStatus = 'pending' | 'succeeded' | 'failed' | 'cancelled';

export interface DeliveryRow {
  readonly id: string;
  readonly eventId: string;
  readonly topic: string;
  readonly resourceId: string | undefined;
  readonly status: DeliveryStatus;
  readonly attempts: number;
  readonly responseStatus: number | undefined;
  readonly errorCode: string | undefined;
  readonly durationMs: number | undefined;
  readonly occurredAt: Date;
  readonly lastAttemptAt: Date | undefined;
  readonly nextAttemptAt: Date;
}

export interface EndpointPatch {
  readonly url?: string | undefined;
  readonly topics?: readonly string[] | undefined;
  /** Switching on clears the failure count; switching off cancels what waits. */
  readonly enabled?: boolean | undefined;
}

export interface EndpointRepository {
  list(storeId: string): Promise<readonly EndpointRow[]>;
  find(storeId: string, endpointId: string): Promise<EndpointRow | undefined>;
  insert(storeId: string, row: { readonly id: string; readonly url: string; readonly topics: readonly string[]; readonly createdBy: string; readonly at: Date }): Promise<void>;
  update(storeId: string, endpointId: string, patch: EndpointPatch, at: Date): Promise<boolean>;
  setPreviousSecretExpiry(storeId: string, endpointId: string, expiresAt: Date, at: Date): Promise<void>;
  remove(storeId: string, endpointId: string): Promise<boolean>;
  deliveries(storeId: string, endpointId: string, limit: number): Promise<readonly DeliveryRow[]>;
  addTest(storeId: string, endpointId: string, delivery: { readonly id: string; readonly eventId: string; readonly topic: string; readonly at: Date }): Promise<void>;
  /** Puts a delivery back in the queue with fresh attempts. False when the endpoint has no such delivery. */
  requeue(storeId: string, endpointId: string, deliveryId: string, at: Date): Promise<boolean>;
}

export interface FannedOut {
  readonly topic: string;
  readonly resourceId: string;
}

export interface ClaimedDelivery {
  readonly id: string;
  readonly eventId: string;
  readonly topic: string;
  readonly resourceId: string | undefined;
  readonly attempts: number;
  readonly occurredAt: Date;
}

export interface ClaimedEndpoint {
  readonly url: string;
  readonly previousSecretExpiresAt: Date | undefined;
}

export interface AttemptOutcome {
  readonly ok: boolean;
  readonly responseStatus: number | undefined;
  readonly errorCode: string | undefined;
  readonly durationMs: number;
  /** When to try again; undefined when the delivery is over. */
  readonly retryAt: Date | undefined;
}

export interface DeliveryRepository {
  /** In the event's own transaction: one delivery per endpoint subscribed to the topic; an event delivered twice adds nothing. */
  fanOut(context: ConsumerContext, of: FannedOut): Promise<void>;
  /** Across stores: endpoints with something due and nobody sending to them, oldest first. */
  dueEndpoints(now: Date, limit: number): Promise<readonly { readonly storeId: string; readonly endpointId: string }[]>;
  /** Takes the endpoint for this long, or undefined when another holds it or it is off. */
  claim(storeId: string, endpointId: string, now: Date, until: Date): Promise<ClaimedEndpoint | undefined>;
  nextDue(storeId: string, endpointId: string, now: Date): Promise<ClaimedDelivery | undefined>;
  renew(storeId: string, endpointId: string, until: Date): Promise<void>;
  release(storeId: string, endpointId: string): Promise<void>;
  /**
   * Records an attempt. A success clears the endpoint's failure count; a failure adds one, and at `switchOffAfter` the
   * endpoint is switched off, what waits is cancelled and `webhook.endpoint_disabled` is announced, all in one transaction.
   */
  record(storeId: string, endpointId: string, deliveryId: string, outcome: AttemptOutcome, now: Date, switchOffAfter: number): Promise<{ readonly switchedOff: boolean }>;
  /** Deletes what was made before this instant; returns how many. */
  sweep(olderThan: Date): Promise<number>;
}

export interface SecretVault {
  put(storeId: string, name: string, plaintext: string): Promise<void>;
  get(storeId: string, name: string): Promise<string | undefined>;
  remove(storeId: string, name: string): Promise<void>;
}

/** The resource as the existing read route shows it to someone with `scope`; null when it is no longer there. */
export interface ResourceReader {
  read(input: { readonly storeId: string; readonly endpointId: string; readonly scope: Scope; readonly resource: string; readonly id: string }): Promise<unknown>;
}

export interface SentOutcome {
  /** The status of the answer, when there was one. Its body and headers are never kept. */
  readonly responseStatus: number | undefined;
  /** Why it failed (`http_status`, or the guard's code); undefined when it succeeded. */
  readonly errorCode: string | undefined;
}

/** Sends one delivery to an address outside the platform, through the fetch guard. Never throws for a failed send. */
export interface Sender {
  send(url: string, request: { readonly body: string; readonly headers: Readonly<Record<string, string>>; readonly timeoutMs: number }): Promise<SentOutcome>;
}
