// The three cost caps of spec §12.6, checked before every model request and
// every image. Spent money counts a pending row at its estimate, so requests in
// flight are not free. A cap is reached when spending is AT it, so the request
// after the one that reached it is the one that stops.
import type { CapHit, JobTokenClaims } from '../../domain/usage.ts';
import type { CapDeps } from './ports.ts';

export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function dayStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** The first cap that is reached, in the order job, account, platform; undefined when there is room. */
export async function checkCaps(
  deps: CapDeps,
  claims: Pick<JobTokenClaims, 'storeId' | 'jobId' | 'accountId'>,
  now: Date,
): Promise<CapHit | undefined> {
  const jobSpent = await deps.spend.forJob(claims.storeId, claims.jobId);
  if (jobSpent >= deps.defaults.jobMicroUsd) return 'job';

  const accountCap = (await deps.limits.accountMonthly(claims.accountId)) ?? deps.defaults.accountMonthlyMicroUsd;
  const accountSpent = await deps.spend.forAccountSince(claims.accountId, monthStartUtc(now));
  if (accountSpent >= accountCap) return 'account';

  const platformCap = (await deps.limits.platformDaily()) ?? deps.defaults.platformDailyMicroUsd;
  const platformSpent = await deps.spend.forPlatformSince(dayStartUtc(now));
  if (platformSpent >= platformCap) return 'platform';

  return undefined;
}
