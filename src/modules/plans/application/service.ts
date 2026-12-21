// The plans use cases: the merchant sees the plan and what the store used; the platform admin lists the
// plans and moves an account to another (no billing in the first version, spec 14).
import { requireScope, type Actor, type Principal } from '../../../kernel/actor.ts';
import { newId } from '../../../kernel/ids.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { parsePlanCode, type PlanCode, type PlanOverview, type PlanView } from '../domain/plans.ts';
import type { PlansRepository } from './ports.ts';

export interface PlansDeps {
  readonly repository: PlansRepository;
  readonly clock?: Clock;
}

export interface PlansService {
  /** The plan of the store's owner and the store's usage (scope `read_settings`). */
  planOf(actor: Actor | undefined): Promise<PlanOverview>;
  /** The owner's: asks the platform for a better plan; one request at a time (a second while one is open is refused). */
  requestUpgrade(actor: Actor | undefined): Promise<{ readonly requestedAt: Date }>;
  /** The platform admin's: every plan. */
  listPlans(principal: Principal | undefined): Promise<readonly PlanView[]>;
  /** The platform admin's: moves an account to a plan. */
  changePlan(principal: Principal | undefined, input: { readonly accountId: string; readonly plan: string }): Promise<{ readonly accountId: string; readonly plan: PlanCode }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function requireAdmin(principal: Principal | undefined): Principal {
  if (principal === undefined) throw new AppError('unauthenticated', 'actor.missing');
  if (principal.kind !== 'platform_admin') throw new AppError('forbidden', 'plan.admin_only');
  return principal;
}

export function createPlansService(deps: PlansDeps): PlansService {
  const clock = deps.clock ?? systemClock;
  const { repository } = deps;
  return {
    async planOf(actor) {
      if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
      requireScope(actor, actor.storeId, 'read_settings');
      const overview = await repository.overviewOf(actor.storeId, clock.now());
      if (overview === undefined) throw new AppError('not_found', 'store.not_found');
      return overview;
    },

    async requestUpgrade(actor) {
      if (actor === undefined) throw new AppError('unauthenticated', 'actor.missing');
      if (actor.kind !== 'owner') throw new AppError('forbidden', 'plan.owner_only');
      const at = clock.now();
      const result = await repository.requestUpgrade({ storeId: actor.storeId, accountId: actor.id, id: newId(), at });
      if (result === 'exists') throw new AppError('conflict', 'plan.upgrade_pending');
      return { requestedAt: at };
    },

    async listPlans(principal) {
      requireAdmin(principal);
      return repository.plans();
    },

    async changePlan(principal, input) {
      const admin = requireAdmin(principal);
      const plan = parsePlanCode(input.plan);
      if (plan === undefined) throw new AppError('invalid', 'plan.unknown');
      if (!UUID.test(input.accountId)) throw new AppError('invalid', 'plan.account_invalid');
      const accountId = input.accountId.toLowerCase();
      const result = await repository.setPlan({ accountId, plan, by: admin.id, at: clock.now() });
      if (result === 'account_not_found') throw new AppError('not_found', 'plan.account_not_found');
      return { accountId, plan };
    },
  };
}
