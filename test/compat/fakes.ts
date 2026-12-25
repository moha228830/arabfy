// Fakes of the identity and stores use cases the compatibility routes call (the
// real ones are tested with their own modules; what is asked here is what the
// page is told). Every call is recorded, and the next call to one can be made to
// fail with a given error. Imports nothing of the http fixture, so the shared
// route list (test/support/compat-routes.ts) can use it without a cycle.
import { randomUUID } from 'node:crypto';
import { OWNER_SCOPES, type Actor, type Principal } from '../../src/kernel/actor.ts';
import { AppError } from '../../src/kernel/errors.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import type { CompatIdentity, CompatStores } from '../../src/modules/compat/index.ts';
import type { StoreStatus, StoreSummary } from '../../src/modules/stores/index.ts';

export const URLS: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' };
export const NOW = new Date('2030-03-01T09:00:00.000Z');
export const CODES = ['ABCD-EFGH-JKMN', 'PQRS-TVWX-YZ23', 'CDEF-GHJK-MNPQ', 'RSTV-WXYZ-2345', 'DEFG-HJKM-NPQR'];

export interface Call {
  readonly name: string;
  readonly args: readonly unknown[];
}

export interface Fakes {
  readonly identity: CompatIdentity;
  readonly stores: CompatStores;
  readonly calls: Call[];
  /** The store rows the fake stores hold, by id. */
  readonly rows: Map<string, { summary: StoreSummary; ownerId: string; role: 'owner' | 'staff' }>;
  /** Makes the next call to `name` throw `error`. */
  failNext(name: string, error: AppError): void;
  /** Tickets the fake identity will redeem, once each. */
  readonly tickets: Map<string, Principal>;
  addStore(ownerId: string, input?: Partial<StoreSummary>, role?: 'owner' | 'staff'): StoreSummary;
}

export function storeOf(input: Partial<StoreSummary> = {}): StoreSummary {
  return {
    id: randomUUID(),
    name: 'متجر العطور',
    subdomain: 'perfumes',
    status: 'pending_review' satisfies StoreStatus,
    starred: false,
    paused: false,
    currency: 'SAR',
    locale: 'ar',
    role: 'owner',
    scopes: [],
    createdAt: new Date('2030-02-01T00:00:00.000Z'),
    ...input,
  };
}

function requireOwner(actor: Actor): void {
  if (actor.kind !== 'owner') throw new AppError('forbidden', 'store.owner_only');
}

export function createFakes(): Fakes {
  const calls: Call[] = [];
  const failures = new Map<string, AppError>();
  const rows: Fakes['rows'] = new Map();

  function record(name: string, ...args: unknown[]): void {
    calls.push({ name, args });
    const failure = failures.get(name);
    if (failure !== undefined) {
      failures.delete(name);
      throw failure;
    }
  }

  const tickets = new Map<string, Principal>();
  const identity: CompatIdentity = {
    register: (input) => {
      record('register', input);
      return Promise.resolve({ accountId: randomUUID(), email: input.email.toLowerCase(), sessionToken: 'tok_registered', recoveryCodes: CODES });
    },
    login: (input) => {
      record('login', input);
      return Promise.resolve({ accountId: randomUUID(), email: input.email.toLowerCase(), sessionToken: 'tok_login' });
    },
    logout: (token) => {
      record('logout', token);
      return Promise.resolve();
    },
    me: (principal) => {
      record('me', principal);
      return Promise.resolve({
        accountId: principal?.id ?? '',
        email: 'owner@example.test',
        emailConfirmed: false,
        isPlatformAdmin: false,
        createdAt: NOW,
      });
    },
    recover: (input) => {
      record('recover', input);
      return Promise.resolve({ accountId: randomUUID(), email: input.email.toLowerCase(), sessionToken: 'tok_recovered', remaining: 4 });
    },
    regenerateRecoveryCodes: (principal, input) => {
      record('regenerateRecoveryCodes', principal, input);
      return Promise.resolve({ recoveryCodes: CODES });
    },
    emailConfirmationStatus: (principal) => {
      record('emailConfirmationStatus', principal);
      return Promise.resolve({ email: 'owner@example.test', confirmed: false, pending: false });
    },
    requestEmailConfirmation: (principal) => {
      record('requestEmailConfirmation', principal);
      return Promise.resolve();
    },
    confirmEmail: (principal, input) => {
      record('confirmEmail', principal, input);
      return Promise.resolve();
    },
    issueStreamTicket: (token) => {
      record('issueStreamTicket', token);
      return Promise.resolve({ ticket: 'a'.repeat(43), expiresAt: new Date(NOW.getTime() + 60_000) });
    },
    redeemStreamTicket: (ticket) => {
      record('redeemStreamTicket', ticket);
      const principal = tickets.get(ticket);
      tickets.delete(ticket);
      return Promise.resolve(principal);
    },
  };

  function actorFor(principal: Principal, id: string): Actor | undefined {
    const row = rows.get(id);
    if (row === undefined || row.ownerId !== principal.id) return undefined;
    return row.role === 'owner'
      ? { kind: 'owner', id: principal.id, storeId: id, scopes: OWNER_SCOPES }
      : { kind: 'staff', id: principal.id, storeId: id, scopes: new Set() };
  }

  function change(actor: Actor, patch: Partial<StoreSummary>): StoreSummary {
    const row = rows.get(actor.storeId);
    if (row === undefined) throw new AppError('not_found', 'store.not_found');
    row.summary = { ...row.summary, ...patch };
    return row.summary;
  }

  const stores: CompatStores = {
    actorIn: (principal, id) => {
      record('actorIn', principal, id);
      return Promise.resolve(actorFor(principal, id));
    },
    createStore: (principal, input) => {
      record('createStore', principal, input);
      const summary = storeOf({ name: input.name, currency: 'SAR', locale: input.locale === 'en' ? 'en' : 'ar', subdomain: `shop-${String(rows.size + 1)}` });
      rows.set(summary.id, { summary, ownerId: principal.id, role: 'owner' });
      return Promise.resolve(summary);
    },
    listMyStores: (principal) => {
      record('listMyStores', principal);
      return Promise.resolve([...rows.values()].filter((row) => row.ownerId === principal.id).map((row) => row.summary));
    },
    renameStore: (actor, input) => {
      record('renameStore', actor, input);
      requireOwner(actor);
      return Promise.resolve(change(actor, { name: input.name }));
    },
    updateProfile: (actor, input) => {
      record('updateProfile', actor, input);
      requireOwner(actor);
      return Promise.resolve();
    },
    starStore: (actor, input) => {
      record('starStore', actor, input);
      requireOwner(actor);
      return Promise.resolve(change(actor, { starred: input.starred }));
    },
    changeSubdomain: (actor, input) => {
      record('changeSubdomain', actor, input);
      requireOwner(actor);
      return Promise.resolve(change(actor, { subdomain: input.subdomain }));
    },
    closeStore: (actor) => {
      record('closeStore', actor);
      requireOwner(actor);
      return Promise.resolve(change(actor, { status: 'closed' }));
    },
  };

  return {
    identity,
    stores,
    tickets,
    calls,
    rows,
    failNext: (name, error) => {
      failures.set(name, error);
    },
    addStore(ownerId, input = {}, role = 'owner') {
      const summary = storeOf({ ...input, role });
      rows.set(summary.id, { summary, ownerId, role });
      return summary;
    },
  };
}

