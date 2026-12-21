// What the admin API answers, checked before a screen sees it. Dates arrive as ISO text.
import './zod-setup.ts';
import { z } from 'zod';

const STATUS = z.enum(['pending_review', 'active', 'suspended', 'closed', 'deleted']);
const Page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number() });

export const Login = z.union([
  z.object({ status: z.literal('mfa_required') }),
  z.object({ status: z.literal('mfa_enrol'), secret: z.string(), otpauthUri: z.string() }),
  z.object({ status: z.literal('ok'), recoveryCodes: z.array(z.string()).optional() }),
]);
export type Login = z.infer<typeof Login>;

export const Me = z.object({ accountId: z.string() });

export const StoreRow = z.object({ id: z.string(), name: z.string(), subdomain: z.string(), status: STATUS, ownerEmail: z.string().nullish(), createdAt: z.string(), statusChangedAt: z.string() });
export type StoreRow = z.infer<typeof StoreRow>;
export const StorePage = Page(StoreRow);
export const StoreDetail = StoreRow.extend({
  approvedAt: z.string().nullish(),
  suspendedAt: z.string().nullish(),
  closedAt: z.string().nullish(),
  ownerEmailConfirmed: z.boolean(),
  members: z.number(),
  jobs: z.number(),
  suspensionReason: z.string().nullish(),
});
export type StoreDetail = z.infer<typeof StoreDetail>;
export const Summary = z.object({ id: z.string(), status: STATUS });
export const Entered = z.object({ token: z.string(), expiresAt: z.string() });

export const Allowlist = z.object({ emails: z.array(z.string()), mode: z.enum(['list', 'open']) });

export const RequestRow = z.object({ id: z.string(), kind: z.string(), status: z.enum(['pending', 'replied', 'closed']), name: z.string().nullish(), phone: z.string(), need: z.string(), createdAt: z.string(), accountEmail: z.string().nullish() });
export type RequestRow = z.infer<typeof RequestRow>;
export const RequestPage = Page(RequestRow);

export const JobRow = z.object({ storeId: z.string(), storeName: z.string(), id: z.string(), kind: z.string(), state: z.string(), failureReason: z.string().nullish(), modelRequests: z.number(), createdAt: z.string(), costMicroUsd: z.string() });
export const JobPage = Page(JobRow);
export const Usage = z.object({
  todayMicroUsd: z.string(),
  dailyLimitMicroUsd: z.string().nullish(),
  byStatus: z.record(z.string(), z.number()),
  topAccounts: z.array(z.object({ accountId: z.string(), microUsd: z.string() })),
});

export const AuditRow = z.object({
  source: z.enum(['store', 'platform']),
  id: z.string(),
  storeId: z.string().nullish(),
  storeName: z.string().nullish(),
  actorKind: z.string().nullish(),
  actorId: z.string().nullish(),
  actorEmail: z.string().nullish(),
  action: z.string(),
  outcome: z.string().nullish(),
  details: z.record(z.string(), z.unknown()).nullish(),
  createdAt: z.string(),
});
export type AuditRow = z.infer<typeof AuditRow>;
export const AuditPage = Page(AuditRow);

export const Health = z.object({
  database: z.string(),
  outbox: z.object({ pending: z.number(), dead: z.number(), oldestPendingSeconds: z.number() }),
  jobs: z.object({ queued: z.number(), running: z.number(), failedLastDay: z.number() }),
  requests: z.object({ pending: z.number() }),
  buildSuccess: z.object({ ratePermille: z.number().nullish(), sample: z.number(), firing: z.boolean() }),
  checkedAt: z.string(),
});

const Limits = z.object({ orders: z.number().nullable(), stores: z.number().nullable(), products: z.number().nullable(), staff: z.number().nullable(), aiMonthlyMicroUsd: z.number().nullable(), storageBytes: z.number().nullable() });
const PlanView = z.object({ code: z.string(), nameAr: z.string(), nameEn: z.string(), limits: Limits });
const LimitName = z.enum(['products', 'staff', 'stores', 'storage']);
export const StorePlan = z.object({
  current: PlanView,
  plans: z.array(PlanView),
  usage: z.object({ products: z.number(), staff: z.number(), stores: z.number(), storageBytes: z.number() }),
  over: z.array(LimitName),
});
export type StorePlan = z.infer<typeof StorePlan>;
export const PlanChanged = z.object({ from: z.string(), to: z.string(), over: z.array(LimitName) });

const Count = z.number();
export const Metrics = z.object({
  stores: z.object({ active: Count, pendingReview: Count, suspended: Count, newLast7: Count, newLast30: Count }),
  daily: z.array(z.object({ day: z.string(), currency: z.string(), orders: Count, totalMinor: z.string() })),
  totals: z.array(z.object({ currency: z.string(), orders: Count, totalMinor: z.string() })),
  nearAllowance: z.array(z.object({ storeId: z.string(), storeName: z.string(), used: Count, allowance: Count, percent: Count })),
  buildSuccess: z.object({ ratePermille: z.number().nullish(), sample: Count, firing: z.boolean() }),
  ai: z.object({ todayMicroUsd: z.string(), capMicroUsd: z.string(), capIsDefault: z.boolean() }),
  generatedAt: z.string(),
});
