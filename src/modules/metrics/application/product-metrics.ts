// The admin's door to the product metrics (spec 18): a platform admin reads the
// numbers; nobody else does, and nothing in them identifies a person.
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { Principal } from '../../../kernel/actor.ts';
import type { ProductMetrics } from '../domain/funnel.ts';
import type { MetricsReader } from './ports.ts';

export interface ProductMetricsService {
  /** The product metrics as of now. A platform admin only. */
  read(principal: Principal | undefined): Promise<ProductMetrics>;
}

export interface ProductMetricsDeps {
  readonly reader: MetricsReader;
  readonly clock?: Clock;
}

export function createProductMetrics(deps: ProductMetricsDeps): ProductMetricsService {
  const clock = deps.clock ?? systemClock;
  return {
    async read(principal) {
      if (principal === undefined) throw new AppError('unauthenticated', 'principal.missing');
      if (principal.kind !== 'platform_admin') throw new AppError('forbidden', 'metrics.admin_only');
      return deps.reader.read(clock.now());
    },
  };
}
