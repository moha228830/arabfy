// The build success rate (spec 18, BLD-13): the share of the newest real jobs that succeeded, and the
// line under which the platform raises an alert. Pure: the database reads and the timer are elsewhere.
export const BUILD_SUCCESS = {
  /** How many of the newest real jobs the rate is computed from. */
  window: 200,
  /** The alert fires when the rate is under this, in thousandths (900 = 90.0%). */
  thresholdPermille: 900,
  /** Fewer jobs than this say nothing: one failure of one job is not a 0% platform. */
  minimumJobs: 10,
  /** The key of the alert's row in platform_alerts. */
  alertKey: 'build_success',
} as const;

/** The outcomes of a job that ended on its own. A cancel is the merchant's choice and is not an outcome. */
export type BuildOutcome = 'succeeded' | 'failed' | 'timed_out';

export interface BuildSuccessRate {
  readonly sample: number;
  readonly succeeded: number;
  /** In thousandths, rounded down; undefined with no job at all. */
  readonly ratePermille: number | undefined;
}

export function buildSuccessRate(outcomes: readonly BuildOutcome[]): BuildSuccessRate {
  const sample = outcomes.length;
  const succeeded = outcomes.filter((o) => o === 'succeeded').length;
  return { sample, succeeded, ratePermille: sample === 0 ? undefined : Math.floor((succeeded * 1000) / sample) };
}

/** What the alert should be now; undefined when the sample is too small to say (the alert stays as it is). */
export function shouldFire(rate: BuildSuccessRate): boolean | undefined {
  if (rate.ratePermille === undefined || rate.sample < BUILD_SUCCESS.minimumJobs) return undefined;
  return rate.ratePermille < BUILD_SUCCESS.thresholdPermille;
}
