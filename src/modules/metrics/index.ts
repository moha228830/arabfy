// The metrics module's public surface (spec 18, "product metrics"): the funnel
// events (ids only), the consumer that derives them from the outbox, and the
// admin's read of the numbers. Postgres lives in infra/, the route in http/.
export { createProductMetrics } from './application/product-metrics.ts';
export type { ProductMetricsDeps, ProductMetricsService } from './application/product-metrics.ts';
export { createFunnelConsumer, funnelEventsOf, FUNNEL_EVENT_TYPES } from './application/funnel-consumer.ts';
export type { WriteInTx } from './application/funnel-consumer.ts';
export type { FunnelRecorder, MetricsReader } from './application/ports.ts';
export { FUNNEL_KINDS } from './domain/funnel.ts';
export type { FunnelEvent, FunnelKind, ProductMetrics, Share } from './domain/funnel.ts';
