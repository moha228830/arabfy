// What the admin sees and does across stores (spec 13.5): find a store, read it, let it appear,
// suspend it with a reason and lift that; the sign-up list; the "اطلب متجرك" requests; the build
// jobs and what they cost; the daily platform cap; the audit log; the health of the system.
// Each use case opens with the same door: a platform admin, asked again of identity.
import type { Principal } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { StoreSummary } from '../../stores/index.ts';
import { isUuid, knownStoreId, requireAdmin, type AdminContext } from './context.ts';
import type {
  AuditQuery,
  Loose,
  AuditRow,
  Health,
  JobQuery,
  JobRow,
  Page,
  RequestRow,
  RequestStatus,
  StoreDetail,
  StoreQuery,
  StoreRow,
  UsageSummary,
} from './ports.ts';

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 25;
const REQUEST_STATUSES: readonly RequestStatus[] = ['pending', 'replied', 'closed'];

export function pageOf(query: { readonly limit?: number | undefined; readonly offset?: number | undefined }): { limit: number; offset: number } {
  const limit = query.limit ?? DEFAULT_LIMIT;
  const offset = query.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT || !Number.isInteger(offset) || offset < 0) throw new AppError('invalid', 'admin.page_invalid');
  return { limit, offset };
}

export async function searchStores(ctx: AdminContext, principal: Principal | undefined, query: Loose<StoreQuery>): Promise<Page<StoreRow>> {
  await requireAdmin(ctx, principal);
  const q = query.q?.trim();
  return ctx.reader.searchStores({ ...pageOf(query), ...(q === undefined || q === '' ? {} : { q: q.slice(0, 80) }), status: query.status });
}

export async function storeDetail(ctx: AdminContext, principal: Principal | undefined, storeId: string): Promise<StoreDetail> {
  await requireAdmin(ctx, principal);
  const found = await ctx.reader.storeDetail(knownStoreId(storeId));
  if (found === undefined) throw new AppError('not_found', 'store.not_found');
  return found;
}

/** The store as the admin sees it in a move: the stores module moves it, the admin is an actor there. */
export async function actorFor(ctx: AdminContext, principal: Principal | undefined, storeIdText: string) {
  const admin = await requireAdmin(ctx, principal);
  const storeId = knownStoreId(storeIdText);
  const actor = await ctx.stores.actorIn(admin, storeId);
  if (actor === undefined) throw new AppError('not_found', 'store.not_found');
  return actor;
}

export async function approveStore(ctx: AdminContext, principal: Principal | undefined, storeId: string): Promise<StoreSummary> {
  return ctx.stores.approveStore(await actorFor(ctx, principal, storeId));
}

export async function suspendStore(ctx: AdminContext, principal: Principal | undefined, storeId: string, input: { readonly reason: string }): Promise<StoreSummary> {
  return ctx.stores.suspendStore(await actorFor(ctx, principal, storeId), input);
}

export async function reinstateStore(ctx: AdminContext, principal: Principal | undefined, storeId: string): Promise<StoreSummary> {
  return ctx.stores.unsuspendStore(await actorFor(ctx, principal, storeId));
}

export async function serviceRequests(ctx: AdminContext, principal: Principal | undefined, query: { readonly status?: RequestStatus | undefined; readonly limit?: number | undefined; readonly offset?: number | undefined }): Promise<Page<RequestRow>> {
  await requireAdmin(ctx, principal);
  if (query.status !== undefined && !REQUEST_STATUSES.includes(query.status)) throw new AppError('invalid', 'admin.status_invalid');
  return ctx.reader.serviceRequests({ ...pageOf(query), status: query.status });
}

export async function markRequest(ctx: AdminContext, principal: Principal | undefined, requestId: string, status: RequestStatus): Promise<void> {
  await requireAdmin(ctx, principal);
  if (!REQUEST_STATUSES.includes(status)) throw new AppError('invalid', 'admin.status_invalid');
  const now = ctx.clock.now();
  if (!isUuid(requestId)) throw new AppError('not_found', 'admin.request_not_found');
  const found = await ctx.store.transaction((tx) => tx.setRequestStatus(requestId.toLowerCase(), status, now));
  if (!found) throw new AppError('not_found', 'admin.request_not_found');
}

export async function buildJobs(ctx: AdminContext, principal: Principal | undefined, query: Loose<JobQuery>): Promise<Page<JobRow>> {
  await requireAdmin(ctx, principal);
  return ctx.reader.jobs({ ...pageOf(query), state: query.state, storeId: query.storeId === undefined ? undefined : knownStoreId(query.storeId) });
}

export async function usageSummary(ctx: AdminContext, principal: Principal | undefined): Promise<UsageSummary> {
  await requireAdmin(ctx, principal);
  return ctx.reader.usage(ctx.clock.now());
}

/** The daily platform cap, in micro-dollars (spec 12.6): the breaker the relay reads before it calls the provider. */
export async function setDailyCap(ctx: AdminContext, principal: Principal | undefined, microUsd: bigint): Promise<void> {
  await requireAdmin(ctx, principal);
  if (microUsd < 0n || microUsd > 1_000_000_000_000n) throw new AppError('invalid', 'admin.cap_invalid');
  const now = ctx.clock.now();
  await ctx.store.transaction((tx) => tx.setPlatformDailyLimit(microUsd, ctx.newId(), now));
}

export async function auditLog(ctx: AdminContext, principal: Principal | undefined, query: Loose<AuditQuery>): Promise<Page<AuditRow>> {
  await requireAdmin(ctx, principal);
  return ctx.reader.audit({
    ...pageOf(query),
    storeId: query.storeId === undefined ? undefined : knownStoreId(query.storeId),
    store: query.store?.trim().slice(0, 80) || undefined,
    action: query.action?.trim().slice(0, 80) || undefined,
    actorKind: query.actorKind,
  });
}

export async function systemHealth(ctx: AdminContext, principal: Principal | undefined): Promise<Health> {
  await requireAdmin(ctx, principal);
  return ctx.reader.health(ctx.clock.now());
}
