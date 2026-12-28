import type { LoyaltyEntry, LoyaltySettings, TopBalance } from '../domain/types.ts';

export interface Who {
  readonly kind: string;
  readonly id: string;
}

export interface OrderEarning {
  readonly orderId: string;
  readonly customerId: string;
  readonly earnRate: string;
  readonly returnWindowDays: number;
  readonly expiryMonths: number | null;
  readonly welcomePoints: bigint;
  readonly currency: string;
  /** What the order still stands for, in goods (m27a_order_kept). */
  readonly keptMinor: bigint;
  readonly ended: boolean;
  /** When the order was completed, when it is. */
  readonly completedAt: Date | null;
}

export interface NewRow {
  readonly customerId: string;
  readonly kind: string;
  readonly bucket: 'pending' | 'available';
  readonly points: bigint;
  readonly orderId: string | null;
  readonly reason: string;
  readonly expiresAt: Date | null;
  readonly onceKey: string | null;
}

export interface LoyaltyTx {
  settings(): Promise<LoyaltySettings | undefined>;
  saveSettings(settings: LoyaltySettings, at: Date): Promise<void>;
  /** Writes the order's earning terms once; does nothing for an order with no customer. */
  openOrder(orderId: string, settings: LoyaltySettings): Promise<void>;
  /** The order's earning, its account locked. */
  earning(orderId: string): Promise<OrderEarning | undefined>;
  /** The points of this order per bucket (the earning rows only). */
  orderPoints(orderId: string): Promise<{ readonly pending: bigint; readonly available: bigint }>;
  /** Appends the row and moves the account by it; false when its once-key was used. */
  append(row: NewRow, who: Who, at: Date): Promise<boolean>;
  closeOrder(orderId: string): Promise<void>;
  openOrders(limit: number): Promise<readonly string[]>;
  customerExists(customerId: string): Promise<boolean>;
  account(customerId: string): Promise<{ readonly available: bigint; readonly pending: bigint }>;
  entries(customerId: string): Promise<readonly LoyaltyEntry[]>;
  top(limit: number): Promise<readonly TopBalance[]>;
  /** The accounts with points past their date, and how many of each are still unspent. */
  expirable(now: Date, limit: number): Promise<readonly { readonly customerId: string; readonly points: bigint }[]>;
  completedBefore(customerId: string, orderId: string): Promise<boolean>;
  audit(action: string, entityId: string, who: Who, at: Date): Promise<void>;
}

export interface LoyaltyRepository {
  inStore<T>(storeId: string, fn: (tx: LoyaltyTx) => Promise<T>): Promise<T>;
  /** Stores with open earnings or points that may expire. */
  storesWithWork(now: Date): Promise<readonly string[]>;
}
