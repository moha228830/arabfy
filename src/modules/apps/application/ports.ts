// What the apps use cases need from the outside (spec 18.4): the store's installs on one transaction, the apps themselves
// (the catalogue, from src/apps), one adapter per kind that turns the framework's steps into that kind's work, and the vault
// of keys. The Postgres side is in infra/.
import type { AppHttp } from '../../../kernel/providers/app-http.ts';
import type { SecretStore } from '../../../kernel/secrets/index.ts';
import type { PlanCode } from '../../plans/index.ts';
import type { AppKind, AppManifest } from '../domain/manifest.ts';
import type { AppState } from '../domain/lifecycle.ts';

export interface InstallRecord {
  readonly id: string;
  readonly appId: string;
  readonly kind: AppKind;
  readonly method: 'card' | null;
  readonly state: AppState;
  /** The fields that are not keys, as the merchant gave them. */
  readonly settings: Readonly<Record<string, string>>;
  /** Per key field that is set: the last four characters when it is long enough, else the empty text. Never the key. */
  readonly secretHints: Readonly<Record<string, string>>;
  readonly version: number;
  readonly installedAt: Date;
  readonly updatedAt: Date;
}

export interface InstallPatch {
  readonly state?: AppState;
  readonly settings?: Readonly<Record<string, string>>;
  readonly secretHints?: Readonly<Record<string, string>>;
}

export interface AuditWho {
  readonly kind: string;
  readonly id: string;
}

export interface AuditLine {
  readonly action: string;
  readonly entityId: string;
  readonly details: Readonly<Record<string, string | number | boolean>>;
}

export interface NewInbound {
  readonly id: string;
  readonly appId: string;
  readonly kind: AppKind;
  readonly eventKey: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly receivedAt: Date;
}

export interface ClaimedInbound {
  readonly id: string;
  readonly appId: string;
  readonly attempts: number;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface AppsTx {
  /** The store's currency. */
  currency(): Promise<string>;
  /** The store owner's plan and the app kinds it allows. */
  planKinds(): Promise<{ readonly plan: PlanCode; readonly kinds: readonly AppKind[] }>;
  installs(): Promise<readonly InstallRecord[]>;
  /** The install of an app with its row locked until the transaction ends. */
  lockInstall(appId: string): Promise<InstallRecord | undefined>;
  /** Adds the install, or, when the app was removed before, starts its row again. */
  putInstall(record: InstallRecord): Promise<void>;
  saveInstall(appId: string, patch: InstallPatch, at: Date): Promise<void>;
  audit(who: AuditWho, line: AuditLine, at: Date): Promise<void>;
  /** Writes the notification once; false when this app already has one with this key. */
  recordInbound(row: NewInbound): Promise<boolean>;
  /** Takes a due row for this worker (its next attempt moves on by a growing wait); undefined when it is done, not due or taken. */
  claimInbound(id: string, at: Date): Promise<ClaimedInbound | undefined>;
  finishInbound(id: string, outcome: 'done' | 'failed', error: string, at: Date): Promise<void>;
  /** Turns the card method on for a store that never set it, so a gateway just enabled shows (a switch the merchant has set is kept). */
  switchOnMethod(method: 'card', at: Date): Promise<void>;
}

export interface AppsRepository {
  inStore<T>(storeId: string, fn: (tx: AppsTx) => Promise<T>): Promise<T>;
  /** The notifications whose work is due, across stores (the worker's view: two ids and nothing more). */
  dueInbound(now: Date, limit: number): Promise<readonly { readonly storeId: string; readonly id: string }[]>;
}

/** What an app is given to do its work: its settings, its keys, and the one door out. Nothing else. */
export interface AppRuntime {
  readonly storeId: string;
  readonly appId: string;
  readonly settings: Readonly<Record<string, string>>;
  readonly secrets: Readonly<Record<string, string>>;
  readonly http: AppHttp;
  readonly now: () => Date;
  /** The address of this app's notification entry for this store: what a provider is told to send to. */
  readonly notifyUrl: string;
}

export type VerifyOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: 'rejected' | 'unreachable' };

export interface RawInbound {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>> | undefined;
}

/** What an app read out of a notification, once its signature held. */
export interface InboundMessage {
  /** Unique per event of this app: the same event twice has the same key. */
  readonly eventKey: string;
  /** When the sender says it happened; undefined when the notification does not say. */
  readonly occurredAt: Date | undefined;
  /** What the kind's `apply` needs, as plain JSON. */
  readonly payload: Readonly<Record<string, unknown>>;
}

/** What a kind of app does at each step of the framework. The payment adapter is in src/apps; later kinds add theirs. */
export interface KindAdapter {
  readonly kind: AppKind;
  /** Asks the provider whether the keys are good. */
  verify(manifest: AppManifest, runtime: AppRuntime): Promise<VerifyOutcome>;
  /** Reads a notification: checks its signature and says what it is; undefined for one it does not recognise; throws for a bad signature. */
  read(manifest: AppManifest, runtime: AppRuntime, raw: RawInbound): Promise<InboundMessage | undefined>;
  /** For a kind whose one notification carries several messages: all of them (used in place of `read`). */
  readMany?(manifest: AppManifest, runtime: AppRuntime, raw: RawInbound): Promise<readonly InboundMessage[]>;
  /** The text to answer a subscription check with; undefined when the check is not right (spec 18.16). */
  challenge?(manifest: AppManifest, runtime: AppRuntime, query: Readonly<Record<string, string>>): string | undefined;
  /** The background work of one recorded notification. Safe to run again. */
  apply(storeId: string, manifest: AppManifest, payload: Readonly<Record<string, unknown>>): Promise<void>;
  /** Whether the app has work not yet finished that removing it would strand: a pending payment, a refund not yet given back, an open shipment. */
  hasOpenWork(storeId: string, manifest: AppManifest): Promise<boolean>;
}

export type AppVault = Pick<SecretStore, 'put' | 'get' | 'remove'>;
