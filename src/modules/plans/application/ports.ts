// What the plans use cases need from the outside, implemented in infra/postgres-plans.ts.
import type { PlanCode, PlanOverview, PlanView } from '../domain/plans.ts';

export type SetPlanResult = 'ok' | 'account_not_found';

export interface PlansRepository {
  /** The three plans, first plan first. */
  plans(): Promise<readonly PlanView[]>;
  /** The plan of the store's owner and what the store used, as of `at`; undefined when there is no such store. */
  overviewOf(storeId: string, at: Date): Promise<PlanOverview | undefined>;
  /** Puts the account on the plan. The cycle anchor never moves. Also sets the account's monthly AI credit from the plan. */
  setPlan(input: { readonly accountId: string; readonly plan: PlanCode; readonly by: string; readonly at: Date }): Promise<SetPlanResult>;
  /** Puts the owner's request for a better plan in the platform's queue; 'exists' when one is already open (nothing is written then). */
  requestUpgrade(input: { readonly storeId: string; readonly accountId: string; readonly id: string; readonly at: Date }): Promise<'created' | 'exists'>;
}
