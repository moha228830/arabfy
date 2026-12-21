// The plan of a store as the admin sees and changes it (spec 13.5, 14). The plan belongs to the owner's account,
// so the page shows what the whole account uses. A change needs a written reason, takes effect at once, and leaves
// one audit line in the store's own log. A downgrade under what the account already uses is ALLOWED: spec 14 says a
// limit refuses the next add and deletes nothing (PLN-1), so the answer lists the limits that are now exceeded
// instead of turning the admin away.
import type { Principal } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { parsePlanCode, type PlanCode, type PlanLimits, type PlanView, type UsageView } from '../../plans/index.ts';
import { knownStoreId, requireAdmin, type AdminContext } from './context.ts';
import { actorFor } from './management.ts';

export type LimitName = 'products' | 'staff' | 'stores' | 'storage';

export interface StorePlan {
  readonly current: PlanView;
  readonly plans: readonly PlanView[];
  readonly usage: UsageView;
  /** The limits of the current plan that the account's use is over. */
  readonly over: readonly LimitName[];
}

export interface PlanChanged {
  readonly from: PlanCode;
  readonly to: PlanCode;
  readonly over: readonly LimitName[];
}

const MIN_REASON = 3;
const MAX_REASON = 500;

/** The limits a use is over. The order allowance is not one: it never refuses an order (spec 14). */
export function limitsOver(limits: PlanLimits, usage: UsageView): readonly LimitName[] {
  const over: LimitName[] = [];
  if (limits.products !== null && usage.products > limits.products) over.push('products');
  if (limits.staff !== null && usage.staff > limits.staff) over.push('staff');
  if (limits.stores !== null && usage.stores > limits.stores) over.push('stores');
  if (limits.storageBytes !== null && usage.storageBytes > limits.storageBytes) over.push('storage');
  return over;
}

async function read(ctx: AdminContext, principal: Principal | undefined, storeIdText: string) {
  const admin = await requireAdmin(ctx, principal);
  const actor = await actorFor(ctx, principal, storeIdText);
  const [overview, plans] = await Promise.all([ctx.plans.planOf(actor), ctx.plans.listPlans(admin)]);
  return { admin, storeId: actor.storeId, overview, plans };
}

export async function storePlan(ctx: AdminContext, principal: Principal | undefined, storeIdText: string): Promise<StorePlan> {
  const { overview, plans } = await read(ctx, principal, storeIdText);
  return { current: overview.plan, plans, usage: overview.usage, over: limitsOver(overview.plan.limits, overview.usage) };
}

export async function changeStorePlan(ctx: AdminContext, principal: Principal | undefined, storeIdText: string, input: { readonly plan: string; readonly reason: string }): Promise<PlanChanged> {
  const { admin, storeId, overview, plans } = await read(ctx, principal, knownStoreId(storeIdText));
  const reason = input.reason.trim();
  if (reason.length < MIN_REASON) throw new AppError('invalid', 'admin.plan_reason_required');
  const target = parsePlanCode(input.plan);
  const next = plans.find((p) => p.code === target);
  if (target === undefined || next === undefined) throw new AppError('invalid', 'plan.unknown');
  if (target === overview.plan.code) throw new AppError('conflict', 'admin.plan_unchanged');
  const accountId = await ctx.reader.ownerAccountOf(storeId);
  if (accountId === undefined) throw new AppError('invalid', 'admin.plan_no_owner');
  await ctx.plans.changePlan(principal, { accountId, plan: target });
  const over = limitsOver(next.limits, overview.usage);
  const at = ctx.clock.now();
  // The line sits in the store's own log, where its owner and the audit screen both read it. The entity is the store.
  await ctx.entries.inStore(storeId, (tx) =>
    tx.audit({ id: ctx.newId(), adminAccountId: admin.id, action: 'plan.changed', entryId: storeId, details: { from: overview.plan.code, to: target, reason: reason.slice(0, MAX_REASON), over: over.join(',') }, at }),
  );
  return { from: overview.plan.code, to: target, over };
}
