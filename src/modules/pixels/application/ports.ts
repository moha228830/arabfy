// What the pixel use cases need (spec 18.16). Postgres is in infra/; Meta's server event is sent by the app, given by the
// composition root.
import type { OrderStatus } from '../../orders/index.ts';

export interface EnabledPixel {
  readonly appId: string;
  readonly settings: Readonly<Record<string, string>>;
  /** Whether the app holds a server token. */
  readonly hasToken: boolean;
}

export interface OrderForPurchase {
  readonly orderId: string;
  readonly status: OrderStatus;
  readonly totalMinor: string;
  readonly currency: string;
  readonly createdAt: Date;
}

export interface OrderForServerEvent extends OrderForPurchase {
  readonly phone: string;
  readonly email: string;
  readonly consent: boolean;
}

export interface PixelsTx {
  enabled(): Promise<readonly EnabledPixel[]>;
  currency(): Promise<string | undefined>;
  banner(): Promise<boolean>;
  saveBanner(on: boolean, at: Date): Promise<void>;
  orderByToken(token: string): Promise<OrderForPurchase | undefined>;
  /** The order of this id with its tracking token, for a claim to be checked against. */
  orderForClaim(orderId: string): Promise<(OrderForPurchase & { readonly token: string }) | undefined>;
  /** True the first time an order is claimed, false ever after. */
  claimPurchase(orderId: string, at: Date): Promise<boolean>;
  queueServerEvent(orderId: string, at: Date): Promise<void>;
  takeDue(now: Date, limit: number, holdUntil: Date): Promise<readonly { readonly orderId: string; readonly attempts: number }[]>;
  orderForEvent(orderId: string): Promise<OrderForServerEvent | undefined>;
  markSent(orderId: string, at: Date): Promise<void>;
  markSkipped(orderId: string): Promise<void>;
  markFailed(orderId: string, failure: { readonly attempts: number; readonly next: Date; readonly dead: boolean; readonly code: string }): Promise<void>;
}

export interface PixelsRepository {
  inStore<T>(storeId: string, fn: (tx: PixelsTx) => Promise<T>): Promise<T>;
  storesDue(now: Date): Promise<readonly string[]>;
}

export interface ServerPurchase {
  readonly orderId: string;
  readonly at: Date;
  readonly totalMinor: string;
  readonly value: number;
  readonly currency: string;
  readonly phone: string | undefined;
  readonly email: string | undefined;
}

export type ServerResult = { readonly ok: true } | { readonly ok: false; readonly permanent: boolean; readonly code: string };

export interface ServerEvents {
  /** Sends one Purchase to Meta, or undefined when the store's app is not on. */
  send(storeId: string, event: ServerPurchase): Promise<ServerResult | undefined>;
}
