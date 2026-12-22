// The cost caps and the relay's and the tool door's limits (spec 12.5, 12.6), read once from the settings.
import type { StudioConfig } from '../config.ts';
import { usdToMicroUsd } from '../modules/studio/application/usage/index.ts';
import type { ToolsConfig } from '../modules/studio/application/tools/index.ts';
import type { CostCaps } from '../modules/studio/domain/usage.ts';

export const RELAY_LIMITS = { maxOutputTokens: 8192, maxContextTokens: 100_000, estimateMicroUsd: 10_000n };
export const TOOLS_LIMITS: ToolsConfig = {
  // The theme's own pictures and a picture for each of the suggested products (up to 8): the cost caps still bound the spend.
  maxImagesPerJob: 16,
  imageEstimateMicroUsd: 3000n,
  maxImageBytes: 2 * 1024 * 1024,
  imageTimeoutMs: 60_000,
};

function microOf(usd: number): bigint {
  const value = usdToMicroUsd(usd);
  if (value === undefined) throw new Error('a cost cap is not a valid dollar amount');
  return value;
}

export function capsOf(studio: StudioConfig): CostCaps {
  return { jobMicroUsd: microOf(studio.capsUsd.job), accountMonthlyMicroUsd: microOf(studio.capsUsd.accountMonthly), platformDailyMicroUsd: microOf(studio.capsUsd.platformDaily) };
}
