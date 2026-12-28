// The AI limits are the studio's table; the admin and the plans change them through these, on their own transaction.
// `Scope` is what the caller's database driver calls that transaction: only the infrastructure names it.

export type SetPlatformDailyLimit<Scope> = (tx: Scope, limitMicroUsd: bigint, id: string, at: Date) => Promise<void>;

/** The monthly AI credit of an account follows its plan; an unlimited plan leaves the configured default. */
export type FollowPlanCredit<Scope> = (tx: Scope, accountId: string, plan: string, at: Date) => Promise<void>;
