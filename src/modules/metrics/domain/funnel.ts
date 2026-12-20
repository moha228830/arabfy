// The product metrics of spec 18, as the module hands them out. A funnel event
// is ids and an instant: no name, phone, address or e-mail ever enters it.

export const FUNNEL_KINDS = [
  'signed_up',
  'store_created',
  'store_published',
  'product_added',
  'cart_started',
  'order_placed',
  'order_confirmed',
  'order_expired',
  'build_succeeded',
  'build_failed',
  'ai_edit',
  'ai_cost',
  'rollback_used',
  'merchant_active',
] as const;
export type FunnelKind = (typeof FUNNEL_KINDS)[number];

export interface FunnelEvent {
  /** Given by the writer, so a replayed event is a no-op. */
  readonly id: string;
  readonly kind: FunnelKind;
  readonly at: Date;
  readonly accountId?: string | undefined;
  readonly storeRef?: string | undefined;
  /** The order or the build job the event is about. */
  readonly subjectId?: string | undefined;
  /** For `ai_cost`: micro-dollars. Zero for every other kind. */
  readonly value?: number | undefined;
}

/** A share of something: `null` when there was nothing to take a share of. */
export type Share = number | null;

export interface ProductMetrics {
  readonly asOf: Date;
  /** Spec 18, row 1: where merchants stop. Each step counts merchant accounts. */
  readonly funnel: {
    readonly signedUp: number;
    readonly storeCreated: number;
    readonly storePublished: number;
    readonly firstProduct: number;
    readonly firstOrder: number;
  };
  readonly storesCreated: number;
  readonly storesPublished: number;
  /** Spec 18, row 2: from sign-up to a published store that has products, in minutes (median). */
  readonly minutesToPublishedWithProducts: number | null;
  /** Median minutes from a store's publication to its first order. */
  readonly minutesToFirstOrder: number | null;
  /** Spec 18, row 3: stores published at least 14 days ago, and how many got an order within 14 days. */
  readonly ordersWithin14Days: { readonly eligible: number; readonly received: number; readonly share: Share };
  /** Spec 18, row 4: median time to confirm an order, in minutes, and the share of orders that expired. */
  readonly confirmation: { readonly medianMinutes: number | null; readonly expiredShare: Share };
  readonly orders: { readonly total: number; readonly storesWithOrders: number; readonly perStore: number | null };
  /** Spec 18, row 5: carts started and orders placed. */
  readonly cartToOrder: { readonly carts: number; readonly orders: number; readonly share: Share };
  /** Spec 18, row 6: build outcomes and the cost of the AI per store (micro-dollars). */
  readonly builds: { readonly succeeded: number; readonly failed: number; readonly successShare: Share };
  readonly aiCost: { readonly totalMicros: number; readonly stores: number; readonly perStoreMicros: number | null };
  /** Spec 18, row 7: use of AI edits and of rolling back. */
  readonly features: { readonly aiEdits: number; readonly storesWithAiEdits: number; readonly rollbacks: number; readonly storesWithRollbacks: number };
  /** Spec 18, row 8: of the accounts that signed up 28 or more days ago, those active again 28 days after signing up. */
  readonly retention4Weeks: { readonly eligible: number; readonly retained: number; readonly share: Share };
}

export function shareOf(part: number, whole: number): Share {
  return whole === 0 ? null : part / whole;
}
