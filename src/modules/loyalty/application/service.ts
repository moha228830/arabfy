// The loyalty programme (spec 18.14). The ledger is written by reconciling an order: what it should have earned as it stands
// now (pending until completed and past the return window, then available) minus what the ledger says it has, as one row per
// change. Running it again changes nothing, so the order of events does not matter.
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { pointsEarned } from '../domain/points.ts';
import { DEFAULT_SETTINGS, type CustomerPoints, type LoyaltySettings, type TopBalance } from '../domain/types.ts';
import type { LoyaltyRepository, LoyaltyTx, Who } from './ports.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const DAY_MS = 86_400_000;
const SYSTEM: Who = { kind: 'system', id: 'loyalty' };
const BATCH = 100;

export interface LoyaltyService {
  settings(actor: Actor | undefined): Promise<LoyaltySettings>;
  saveSettings(actor: Actor | undefined, input: LoyaltySettings): Promise<LoyaltySettings>;
  customer(actor: Actor | undefined, customerId: string): Promise<CustomerPoints>;
  adjust(actor: Actor | undefined, customerId: string, input: { readonly points: string; readonly reason: string }): Promise<CustomerPoints>;
  top(actor: Actor | undefined): Promise<readonly TopBalance[]>;
  /** What an order of this amount would earn; 0 when the programme is off (the cart page's line). */
  earnedFor(storeId: string, amountMinor: bigint, currency: string): Promise<number>;
  /** Brings an order's earning to what it should be now; safe to run any number of times. */
  reconcile(storeId: string, orderId: string): Promise<void>;
  /** The job: earnings whose window passed become available, and points past their date expire. */
  runDue(): Promise<{ readonly reconciled: number; readonly expired: number }>;
}

const monthsLater = (from: Date, months: number): Date => {
  const d = new Date(from);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
};

function checkSettings(s: LoyaltySettings): LoyaltySettings {
  const whole = /^\d{1,9}$/u;
  const rate = /^\d{1,4}(\.\d{1,4})?$/u;
  const ok =
    rate.test(s.earnRate) && Number(s.earnRate) <= 1000 && whole.test(s.pointValueMinor) && BigInt(s.pointValueMinor) >= 1n && BigInt(s.pointValueMinor) <= 1_000_000n && whole.test(s.minRedeemPoints) && whole.test(s.welcomePoints) && BigInt(s.welcomePoints) <= 1_000_000n &&
    Number.isInteger(s.maxSharePercent) && s.maxSharePercent >= 1 && s.maxSharePercent <= 100 && (s.expiryMonths === null || (Number.isInteger(s.expiryMonths) && s.expiryMonths >= 1 && s.expiryMonths <= 120)) &&
    Number.isInteger(s.returnWindowDays) && s.returnWindowDays >= 0 && s.returnWindowDays <= 365;
  if (!ok) throw new AppError('invalid', 'loyalty.settings_invalid');
  return s;
}

const settingsOf = async (tx: LoyaltyTx): Promise<LoyaltySettings> => (await tx.settings()) ?? DEFAULT_SETTINGS;

async function known(tx: LoyaltyTx, customerId: string): Promise<string> {
  if (!UUID.test(customerId) || !(await tx.customerExists(customerId))) throw new AppError('not_found', 'loyalty.customer_not_found');
  return customerId.toLowerCase();
}

async function pointsOf(tx: LoyaltyTx, customerId: string): Promise<CustomerPoints> {
  const a = await tx.account(customerId);
  return { customerId, available: a.available.toString(), pending: a.pending.toString(), entries: await tx.entries(customerId) };
}

async function reconcileIn(tx: LoyaltyTx, orderId: string, at: Date): Promise<void> {
  const settings = await settingsOf(tx);
  if (settings.enabled) await tx.openOrder(orderId, settings);
  const e = await tx.earning(orderId);
  if (e === undefined || !isCurrencyCode(e.currency)) return;
  const ready = e.completedAt !== null && at.getTime() - e.completedAt.getTime() >= e.returnWindowDays * DAY_MS;
  const target = e.ended ? 0n : pointsEarned(e.keptMinor, e.earnRate, e.currency);
  const have = await tx.orderPoints(orderId);
  const pendingTarget = ready ? 0n : target;
  const availableTarget = ready ? target : 0n;
  const row = (kind: string, bucket: 'pending' | 'available', points: bigint, expiresAt: Date | null = null): Promise<boolean> =>
    tx.append({ customerId: e.customerId, kind, bucket, points, orderId, reason: '', expiresAt, onceKey: null }, SYSTEM, at);
  if (pendingTarget !== have.pending) await row('pending', 'pending', pendingTarget - have.pending);
  if (availableTarget > have.available) await row('earn', 'available', availableTarget - have.available, e.expiryMonths === null ? null : monthsLater(at, e.expiryMonths));
  else if (availableTarget < have.available) await row('takeback', 'available', availableTarget - have.available);
  // A welcome bonus: the first order of this customer that reaches availability.
  if (ready && target > 0n && e.welcomePoints > 0n && !(await tx.completedBefore(e.customerId, orderId))) {
    await tx.append({ customerId: e.customerId, kind: 'welcome', bucket: 'available', points: e.welcomePoints, orderId, reason: '', expiresAt: e.expiryMonths === null ? null : monthsLater(at, e.expiryMonths), onceKey: `welcome:${e.customerId}` }, SYSTEM, at);
  }
  if (ready || e.ended) await tx.closeOrder(orderId);
}

/** `open`: whether a store may switch the programme on. Not until shoppers sign in (m28): points nobody can spend would
 * pile up and the cart would promise them. Off, every earned point is still honoured and nothing else changes. */
export function createLoyaltyService(deps: { readonly repository: LoyaltyRepository; readonly clock?: Clock | undefined; readonly open?: boolean | undefined }): LoyaltyService {
  const clock = deps.clock ?? systemClock;
  // Async, so a refused scope is a rejected promise like every other refusal.
  async function inStore<T>(actor: Actor | undefined, scope: Scope, fn: (tx: LoyaltyTx, who: Who, at: Date) => Promise<T>): Promise<T> {
    const checked = requireScope(actor, actor?.storeId ?? '', scope);
    return deps.repository.inStore(checked.storeId, (tx) => fn(tx, { kind: checked.kind, id: checked.id }, clock.now()));
  }



  return {
    settings: (actor) => inStore(actor, 'read_marketing', settingsOf),
    saveSettings: (actor, input) =>
      inStore(actor, 'write_marketing', async (tx, who, at) => {
        if (input.enabled && deps.open !== true && !(await settingsOf(tx)).enabled) throw new AppError('conflict', 'loyalty.not_yet');
        await tx.saveSettings(checkSettings(input), at);
        await tx.audit('loyalty.settings_saved', actor?.storeId ?? '', who, at);
        return settingsOf(tx);
      }),
    customer: (actor, customerId) => inStore(actor, 'read_marketing', async (tx) => pointsOf(tx, await known(tx, customerId))),
    async adjust(actor, customerId, input) {
      const reason = input.reason.trim();
      if (!/^-?[1-9]\d{0,8}$/u.test(input.points)) throw new AppError('invalid', 'loyalty.points_invalid');
      if (reason === '' || reason.length > 300) throw new AppError('invalid', 'loyalty.reason_required');
      return inStore(actor, 'write_marketing', async (tx, who, at) => {
        const id = await known(tx, customerId);
        const points = BigInt(input.points);
        // A merchant's adjustment never makes the balance negative.
        if (points < 0n && (await tx.account(id)).available + points < 0n) throw new AppError('conflict', 'loyalty.balance_too_low');
        await tx.append({ customerId: id, kind: 'adjust', bucket: 'available', points, orderId: null, reason, expiresAt: null, onceKey: null }, who, at);
        await tx.audit('loyalty.adjusted', id, who, at);
        return pointsOf(tx, id);
      });
    },
    top: (actor) => inStore(actor, 'read_marketing', (tx) => tx.top(50)),
    earnedFor: (storeId, amountMinor, currency) =>
      deps.repository.inStore(storeId, async (tx) => {
        const s = await settingsOf(tx);
        return s.enabled && isCurrencyCode(currency) ? Number(pointsEarned(amountMinor, s.earnRate, currency)) : 0;
      }),
    reconcile: (storeId, orderId) => deps.repository.inStore(storeId, (tx) => reconcileIn(tx, orderId, clock.now())),
    async runDue() {
      let reconciled = 0;
      let expired = 0;
      const at = clock.now();
      for (const storeId of await deps.repository.storesWithWork(at)) {
        for (const orderId of await deps.repository.inStore(storeId, (tx) => tx.openOrders(BATCH))) {
          await deps.repository.inStore(storeId, (tx) => reconcileIn(tx, orderId, at));
          reconciled += 1;
        }
        // Each pass takes what is past its date and still unspent; a second pass finds nothing.
        await deps.repository.inStore(storeId, async (tx) => {
          for (const lot of await tx.expirable(at, BATCH)) {
            await tx.append({ customerId: lot.customerId, kind: 'expire', bucket: 'available', points: -lot.points, orderId: null, reason: '', expiresAt: null, onceKey: null }, SYSTEM, at);
            expired += 1;
          }
        });
      }
      return { reconciled, expired };
    },
  };
}
