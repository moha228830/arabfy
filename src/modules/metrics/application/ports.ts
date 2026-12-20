// What the metrics use cases need from outside. Postgres implements both in infra/.
import type { FunnelEvent, ProductMetrics } from '../domain/funnel.ts';

export interface FunnelRecorder {
  /** Appends one event; one with the same id is already there is a no-op. */
  record(event: FunnelEvent): Promise<void>;
}

export interface MetricsReader {
  /** Every metric as of `now`, read in one read-only transaction as the platform role. */
  read(now: Date): Promise<ProductMetrics>;
}
