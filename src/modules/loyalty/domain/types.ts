export interface LoyaltySettings {
  readonly enabled: boolean;
  readonly earnRate: string;
  readonly pointValueMinor: string;
  readonly minRedeemPoints: string;
  readonly maxSharePercent: number;
  readonly expiryMonths: number | null;
  readonly welcomePoints: string;
  readonly returnWindowDays: number;
}

export const DEFAULT_SETTINGS: LoyaltySettings = { enabled: false, earnRate: '1', pointValueMinor: '5', minRedeemPoints: '0', maxSharePercent: 50, expiryMonths: null, welcomePoints: '0', returnWindowDays: 0 };

export interface LoyaltyEntry {
  readonly kind: string;
  readonly bucket: 'pending' | 'available';
  readonly points: string;
  readonly orderId: string | null;
  readonly orderNumber: number | null;
  readonly reason: string;
  readonly at: Date;
  readonly expiresAt: Date | null;
}

export interface CustomerPoints {
  readonly customerId: string;
  readonly available: string;
  readonly pending: string;
  readonly entries: readonly LoyaltyEntry[];
}

export interface TopBalance {
  readonly customerId: string;
  readonly name: string;
  readonly phone: string;
  readonly available: string;
  readonly pending: string;
}
