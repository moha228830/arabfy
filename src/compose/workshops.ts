// Where the workshops run (spec §4.3, §5.4), chosen once from the settings: nothing for Docker (the
// studio and the attached files build their local providers as they always did), and for E2B the
// SDK, the build workshop provider, the extraction workshop factory and the janitor that removes
// what a crash left. Deployed next to another product the answer is always E2B: a Docker workshop
// would hand this program control of the host.
import type { WorkshopConfig } from '../config.ts';
import type { WorkshopProvider } from '../modules/studio/domain/workshop.ts';
import { createE2bExtractWorkshopFactory, type ExtractWorkshopFactory } from '../modules/studio/infra/extract/index.ts';
import type { E2bSdk } from '../modules/studio/infra/workshop/e2b/port.ts';
import { createE2bWorkshopProvider } from '../modules/studio/infra/workshop/e2b/provider.ts';
import { guardE2b } from '../modules/studio/infra/workshop/e2b/guarded-sdk.ts';
import { createRealE2bSdk, isE2bFault } from '../modules/studio/infra/workshop/e2b/sdk.ts';
import type { ProviderCalls } from '../kernel/providers/provider-calls.ts';

export interface ComposedWorkshops {
  /** Absent with Docker: the studio then builds its own local provider. */
  readonly provider: WorkshopProvider | undefined;
  /** Absent with Docker: the attached files then build their own local workshop. */
  readonly extract: ExtractWorkshopFactory | undefined;
  /** At start-up: kills the E2B sandboxes of this program that a crash left behind. Returns how many. */
  sweep(): Promise<number>;
}

/** A crash leaves sandboxes that die by themselves within their lifetime; this removes the ones older than a few minutes sooner. */
const SWEEP_OLDER_THAN_MS = 5 * 60_000;

export function composeWorkshops(config: WorkshopConfig, providers: ProviderCalls, sdk?: E2bSdk): ComposedWorkshops {
  if (config.provider === 'docker') return { provider: undefined, extract: undefined, sweep: () => Promise.resolve(0) };
  const e2b = guardE2b(sdk ?? createRealE2bSdk({ apiKey: config.apiKey }), providers, isE2bFault);
  const provider = createE2bWorkshopProvider({ sdk: e2b, template: config.workshopTemplate, publicBaseUrl: config.publicBaseUrl });
  const extract = createE2bExtractWorkshopFactory({ sdk: e2b, template: config.extractTemplate });
  return {
    provider,
    extract,
    async sweep() {
      return (await provider.sweep({ olderThanMs: SWEEP_OLDER_THAN_MS })) + (await extract.sweep());
    },
  };
}
