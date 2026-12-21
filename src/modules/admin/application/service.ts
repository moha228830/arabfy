// The admin module's use cases, wired to one set of ports. The HTTP edge, the worker and the
// composition root hold this and nothing deeper.
import type { Principal } from '../../../kernel/actor.ts';
import type { SessionAuthenticator, StoreActorResolver } from '../../../kernel/http/auth.ts';
import type { SignupMode } from '../../identity/index.ts';
import type { StoreSummary } from '../../stores/index.ts';
import { contextOf, requireAdmin, type AdminDeps } from './context.ts';
import { platformMetrics } from './metrics.ts';
import type { PlatformMetrics } from './metrics-types.ts';
import { changeStorePlan, storePlan, type PlanChanged, type StorePlan } from './plan-change.ts';
import { accessLog, currentEntry, enterStore, entryActors, entryAuthenticator, leaveEntry, leaveStore, type CurrentEntry, type Entry, type EntryInput } from './entry.ts';
import {
  approveStore,
  auditLog,
  buildJobs,
  markRequest,
  reinstateStore,
  searchStores,
  serviceRequests,
  setDailyCap,
  storeDetail,
  suspendStore,
  systemHealth,
  usageSummary,
} from './management.ts';
import type { AuditQuery, AuditRow, Health, Loose, JobQuery, JobRow, Page, RequestRow, RequestStatus, StoreDetail, StoreQuery, StoreRow, UsageSummary } from './ports.ts';
import { adminSessionStore, signIn, signOut, type SignInInput, type SignInResult } from './sign-in.ts';

export interface Admin {
  // Sign-in (the admin host's cookie session).
  signIn(input: SignInInput): Promise<SignInResult>;
  signOut(sessionToken: string): Promise<void>;
  /** The kernel's AdminSessionStore: what the cookie guard asks per request. */
  readonly sessions: ReturnType<typeof adminSessionStore>;
  /** Who the signed-in admin is, for the page's top bar. */
  whoAmI(principal: Principal | undefined): Promise<{ readonly accountId: string }>;

  // Stores (13.5).
  searchStores(principal: Principal | undefined, query: Loose<StoreQuery>): Promise<Page<StoreRow>>;
  storeDetail(principal: Principal | undefined, storeId: string): Promise<StoreDetail>;
  approveStore(principal: Principal | undefined, storeId: string): Promise<StoreSummary>;
  suspendStore(principal: Principal | undefined, storeId: string, input: { readonly reason: string }): Promise<StoreSummary>;
  reinstateStore(principal: Principal | undefined, storeId: string): Promise<StoreSummary>;
  /** The plan of the store's owner, every plan to choose from, and what the account uses. */
  storePlan(principal: Principal | undefined, storeId: string): Promise<StorePlan>;
  /** Moves the owner's account to a plan, with a written reason; allowed under the account's use, and says what is over. */
  changeStorePlan(principal: Principal | undefined, storeId: string, input: { readonly plan: string; readonly reason: string }): Promise<PlanChanged>;
  /** The platform's numbers: stores, orders and sales per day and currency, AI spend against the cut-off, allowances, builds. */
  metrics(principal: Principal | undefined): Promise<PlatformMetrics>;

  // The entry into a store (UI-9).
  enterStore(principal: Principal | undefined, storeId: string, input: EntryInput): Promise<Entry>;
  leaveStore(principal: Principal | undefined, storeId: string): Promise<void>;
  /** The merchant panel's banner: the entry a bearer principal is inside. */
  currentEntry(principal: Principal | undefined): Promise<CurrentEntry | undefined>;
  /** The admin leaves with the entry token the panel holds. */
  leaveEntry(principal: Principal | undefined): Promise<void>;
  /** What the merchant reads in their own log. */
  accessLog(principal: Principal | undefined, storeId: string): ReturnType<typeof accessLog>;
  /** The merchant surface's authenticator and actor resolver, taught the entry (wrap the identity and stores ones with these). */
  entryAuthenticator(inner: SessionAuthenticator): SessionAuthenticator;
  entryActors(inner: StoreActorResolver): StoreActorResolver;

  // The sign-up list (spec 8).
  allowedEmails(principal: Principal | undefined): Promise<string[]>;
  allowEmail(principal: Principal | undefined, email: string): Promise<void>;
  disallowEmail(principal: Principal | undefined, email: string): Promise<void>;
  signupMode(principal: Principal | undefined): Promise<SignupMode>;
  setSignupMode(principal: Principal | undefined, mode: SignupMode): Promise<void>;

  // Requests, jobs, usage, cap, audit, health.
  serviceRequests(principal: Principal | undefined, query: { readonly status?: RequestStatus | undefined; readonly limit?: number | undefined; readonly offset?: number | undefined }): Promise<Page<RequestRow>>;
  markRequest(principal: Principal | undefined, requestId: string, status: RequestStatus): Promise<void>;
  buildJobs(principal: Principal | undefined, query: Loose<JobQuery>): Promise<Page<JobRow>>;
  usage(principal: Principal | undefined): Promise<UsageSummary>;
  setDailyCap(principal: Principal | undefined, microUsd: bigint): Promise<void>;
  auditLog(principal: Principal | undefined, query: Loose<AuditQuery>): Promise<Page<AuditRow>>;
  health(principal: Principal | undefined): Promise<Health>;
}

export function createAdmin(deps: AdminDeps): Admin {
  const ctx = contextOf(deps);
  return {
    signIn: (input) => signIn(ctx, input),
    signOut: (token) => signOut(ctx, token),
    sessions: adminSessionStore(ctx),
    whoAmI: async (principal) => ({ accountId: (await requireAdmin(ctx, principal)).id }),
    searchStores: (p, q) => searchStores(ctx, p, q),
    storeDetail: (p, id) => storeDetail(ctx, p, id),
    approveStore: (p, id) => approveStore(ctx, p, id),
    suspendStore: (p, id, input) => suspendStore(ctx, p, id, input),
    reinstateStore: (p, id) => reinstateStore(ctx, p, id),
    storePlan: (p, id) => storePlan(ctx, p, id),
    changeStorePlan: (p, id, input) => changeStorePlan(ctx, p, id, input),
    metrics: (p) => platformMetrics(ctx, p),
    enterStore: (p, id, input) => enterStore(ctx, p, id, input),
    leaveStore: (p, id) => leaveStore(ctx, p, id),
    currentEntry: (p) => currentEntry(ctx, p),
    leaveEntry: (p) => leaveEntry(ctx, p),
    accessLog: (p, id) => accessLog(ctx, p, id),
    entryAuthenticator: (inner) => entryAuthenticator(ctx, inner),
    entryActors: (inner) => entryActors(ctx, inner),
    allowedEmails: async (p) => ctx.identity.listAllowedEmails(await requireAdmin(ctx, p)),
    allowEmail: async (p, email) => ctx.identity.addAllowedEmail(await requireAdmin(ctx, p), email),
    disallowEmail: async (p, email) => ctx.identity.removeAllowedEmail(await requireAdmin(ctx, p), email),
    signupMode: async (p) => ctx.identity.signupMode(await requireAdmin(ctx, p)),
    setSignupMode: async (p, mode) => ctx.identity.setSignupMode(await requireAdmin(ctx, p), mode),
    serviceRequests: (p, q) => serviceRequests(ctx, p, q),
    markRequest: (p, id, status) => markRequest(ctx, p, id, status),
    buildJobs: (p, q) => buildJobs(ctx, p, q),
    usage: (p) => usageSummary(ctx, p),
    setDailyCap: (p, micro) => setDailyCap(ctx, p, micro),
    auditLog: (p, q) => auditLog(ctx, p, q),
    health: (p) => systemHealth(ctx, p),
  };
}

export { ADMIN_SESSION_COOKIE_SECONDS } from '../domain/rules.ts';
