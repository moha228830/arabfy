// The whole program with a shop, for milestone 27 part A: orders are placed and moved through the real services, the
// outbox runs, and what m27a composes is composed again on the same database so a test can call it.
import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { loadConfig } from '../../src/config.ts';
import { composeRewards, type RewardsComposition } from '../../src/compose/rewards.ts';
import type { PlaceOrderInput, PlacedOrder } from '../../src/modules/orders/index.ts';
import { bootProgram, type Program, type Shop } from '../security/program-kit.ts';

export interface Mailed {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export interface Rig {
  readonly p: Program;
  readonly shop: Shop;
  readonly owner: Actor;
  readonly m: RewardsComposition;
  readonly mails: Mailed[];
  stop(): Promise<void>;
}

export async function boot(): Promise<Rig> {
  // The program's own mail job is held back so that a test sends the card mails itself and sees them.
  const p = await bootProgram({ scheme: 'http', background: { workerMs: 3_600_000 } });
  const shop = await p.shop();
  const config = loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0', PUBLIC_SCHEME: 'http' });
  const mails: Mailed[] = [];
  const m = composeRewards({ db: p.td.db, clock: systemClock, urls: config.urls, keyring: config.secrets, loyaltyOpen: true, mail: { send: async (mail) => void mails.push(mail) } });
  return { p, shop, owner: ownerOf(shop), m, mails, stop: () => p.stop() };
}

export const ownerOf = (shop: Shop): Actor => ({ kind: 'owner', id: shop.accountId, storeId: shop.storeId, scopes: OWNER_SCOPES });

let serial = 0;
/** A phone and an address of its own for each order, so the abuse caps are never what a test meets. */
export function nextShopper(): { readonly phone: string; readonly ip: string } {
  serial += 1;
  return { phone: `05${String(10_000_000 + serial)}`, ip: `10.${(serial >> 8) & 255}.${serial & 255}.7` };
}

export interface PlaceOptions {
  readonly quantity?: number;
  readonly variantId?: string;
  readonly codes?: readonly string[];
  readonly redeem?: { readonly customerId: string; readonly points: bigint };
  readonly phone?: string;
  readonly email?: string;
}

export function place(rig: Rig, options: PlaceOptions = {}): Promise<PlacedOrder> {
  const who = nextShopper();
  const input: PlaceOrderInput = {
    storeId: rig.shop.storeId,
    checkoutSession: randomUUID(),
    idempotencyKey: randomUUID(),
    ip: who.ip,
    channel: 'online_store',
    language: 'ar',
    customer: { name: 'مشترٍ للتجربة', phone: options.phone ?? who.phone, email: options.email ?? '' },
    address: { city: 'Riyadh', line1: 'Test street 1', line2: '', notes: '' },
    request: {
      lines: [{ variantId: options.variantId ?? rig.shop.variantId, quantity: options.quantity ?? 1 }],
      zoneId: rig.shop.zoneId,
      paymentMethod: 'cod',
      ...(options.codes === undefined ? {} : { giftCardCodes: options.codes }),
      ...(options.redeem === undefined ? {} : { redeem: options.redeem }),
    },
  };
  return rig.p.app.orders.placeOrder(input);
}

export async function view(rig: Rig, orderId: string) {
  return rig.p.app.orders.getOrder(rig.owner, orderId);
}

export async function act(rig: Rig, orderId: string, action: Parameters<Rig['p']['app']['orders']['perform']>[2]['action']): Promise<void> {
  await rig.p.app.orders.perform(rig.owner, orderId, { action, refundedToCustomer: true, courierName: 'courier' });
}

/** Confirmed, shipped, delivered and its money collected: the order completes. */
export async function complete(rig: Rig, orderId: string): Promise<void> {
  const order = await view(rig, orderId);
  if (order.status === 'pending_confirmation') await act(rig, orderId, 'confirm');
  await act(rig, orderId, 'ship');
  await act(rig, orderId, 'deliver');
  if ((await view(rig, orderId)).paymentStatus === 'pending') await act(rig, orderId, 'collect');
}

export async function one<T>(rig: Rig, query: string, params: readonly unknown[] = []): Promise<T> {
  const r = await rig.p.td.admin.query<T & Record<string, unknown>>(query, [...params]);
  const [row] = r.rows;
  if (row === undefined) throw new Error(`no row: ${query}`);
  return row;
}

export async function productOf(rig: Rig, variantId: string): Promise<string> {
  return (await one<{ product_id: string }>(rig, 'SELECT product_id FROM catalog_variants WHERE id = $1', [variantId])).product_id;
}

/** Waits until every announced event of the store reached its consumers. */
export async function settled(rig: Rig): Promise<void> {
  await vi.waitFor(async () => expect((await rig.p.td.admin.query('SELECT 1 FROM outbox_events WHERE store_id = $1 AND done_at IS NULL', [rig.shop.storeId])).rows).toHaveLength(0), { timeout: 20_000, interval: 50 });
}

export async function issue(rig: Rig, valueMinor: string): Promise<{ readonly id: string; readonly code: string }> {
  const made = await rig.m.giftCards.issue(rig.owner, { valueMinor });
  return { id: made.card.id, code: made.code };
}

export const balanceOf = async (rig: Rig, id: string): Promise<bigint> => BigInt((await rig.m.giftCards.get(rig.owner, id)).balanceMinor);

/** Every card's cached balance is the sum of its ledger, and never below zero or above what it was issued for. */
export async function ledgersAgree(rig: Rig): Promise<void> {
  const bad = await rig.p.td.admin.query(
    `SELECT g.id FROM gift_cards g WHERE g.balance_minor < 0 OR g.balance_minor > g.initial_minor
        OR g.balance_minor <> (SELECT coalesce(sum(l.amount_minor), 0) FROM gift_card_ledger l WHERE l.store_id = g.store_id AND l.gift_card_id = g.id)`,
  );
  expect(bad.rows).toEqual([]);
}
