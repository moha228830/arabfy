// The admin module's public surface (spec 5.2, 13.5): the platform admin's sign-in, the stores
// and what hangs off them, the entry into a store, and the worker's retention pass. Postgres
// and the disk live in infra/ and are built in the composition root.
export { createAdmin } from './application/service.ts';
export type { Admin } from './application/service.ts';
export type { AdminDeps, AdminIdentity, AdminPlans, AdminStores } from './application/context.ts';
export type { PlanChanged, StorePlan, LimitName } from './application/plan-change.ts';
export type { AiSpend, BuildSuccess, CurrencyTotal, DayTotal, MetricsRead, NearAllowance, PlatformMetrics, StoreCounts } from './application/metrics-types.ts';
export { createRetention } from './application/retention.ts';
export type { Retention, RetentionDeps, RetentionResult } from './application/retention.ts';
export type { Entry, EntryInput, EntryView } from './application/entry.ts';
export type { SignInInput, SignInResult } from './application/sign-in.ts';
export type {
  AdminReader,
  AdminStore,
  AuditRow,
  EntryStore,
  FileEraser,
  Health,
  JobRow,
  Page,
  PurgeRepository,
  RequestRow,
  RequestStatus,
  StoreDetail,
  StoreRow,
  UsageSummary,
} from './application/ports.ts';
export { ENTRY_MS, ENTRY_TOKEN_PREFIX } from './domain/rules.ts';
export { totpCode } from './domain/totp.ts';
