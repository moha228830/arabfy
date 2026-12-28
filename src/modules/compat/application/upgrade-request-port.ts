// The request to raise a plan, written in compat's own queue of service requests on the caller's transaction.
// `Scope` is what the caller's database driver calls that transaction: only the infrastructure names it.

export interface PlanUpgradeRequest {
  readonly id: string;
  readonly accountId: string;
  /** One-way mark of who asked. */
  readonly source: string;
  readonly name: string;
  readonly need: string;
  readonly at: Date;
}

/** 'exists' when the account already has one that is not closed. */
export type OpenPlanUpgradeRequest<Scope> = (tx: Scope, request: PlanUpgradeRequest) => Promise<'created' | 'exists'>;
