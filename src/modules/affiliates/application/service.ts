// Affiliates (spec 18.14). A commission is worked out from the order as it stands; only the payments the merchant records
// are stored. No money passes through the platform: the merchant marks what they paid, with their reference and date.
import { createHash, randomBytes } from 'node:crypto';
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { normalizePhoneFor } from '../../../kernel/phone.ts';
import { commissionOf, standing, } from '../domain/commission.ts';
import { DEFAULT_AFFILIATE_SETTINGS, type AffiliateSettings, type AffiliateSummary, type AffiliateView, type CommissionLine, type PublicStatement, type Statement, type Totals } from '../domain/types.ts';
import type { AffiliateInput, AffiliateRepository, AffiliateTx, OrderFacts, Who } from './ports.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const CODE = /^[a-z0-9_-]{3,32}$/u;
const RATE = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/u;
const TOKEN = /^[A-Za-z0-9_-]{32}$/u;

export type { PublicStatement };

export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

export interface AffiliateRequest {
  readonly name: string;
  readonly phone?: string | undefined;
  readonly email?: string | undefined;
  readonly code?: string | undefined;
  readonly ratePercent: string;
  readonly enabled?: boolean | undefined;
}

export interface AffiliateService {
  settings(actor: Actor | undefined): Promise<AffiliateSettings>;
  saveSettings(actor: Actor | undefined, input: AffiliateSettings): Promise<AffiliateSettings>;
  list(actor: Actor | undefined): Promise<readonly AffiliateSummary[]>;
  /** The store's subdomain: the address its links are made on. */
  subdomain(actor: Actor | undefined): Promise<string>;
  create(actor: Actor | undefined, input: AffiliateRequest): Promise<AffiliateView>;
  update(actor: Actor | undefined, id: string, input: AffiliateRequest): Promise<AffiliateView>;
  remove(actor: Actor | undefined, id: string): Promise<void>;
  statement(actor: Actor | undefined, id: string): Promise<Statement>;
  pay(actor: Actor | undefined, id: string, input: { readonly reference?: string | undefined; readonly paidOn: string }): Promise<Statement>;
  /** A new private link for the affiliate's own page; the old one stops at once. */
  issueLink(actor: Actor | undefined, id: string): Promise<{ readonly token: string }>;
  revokeLink(actor: Actor | undefined, id: string): Promise<void>;
  publicStatement(token: string): Promise<PublicStatement | undefined>;
  visit(storeId: string, code: string, count: boolean): Promise<{ readonly cookieDays: number } | undefined>;
  attachCart(storeId: string, cartTokenHash: string, code: string, seenAt: Date): Promise<void>;
}

interface Computed extends CommissionLine {
  readonly affiliateId: string;
}

function lineOf(o: OrderFacts, windowDays: number, now: Date): Computed {
  const commission = o.selfReferral || !isCurrencyCode(o.currency) ? 0n : commissionOf(o.keptMinor, o.ratePercent, o.currency);
  const s = standing({ commissionMinor: commission, paidMinor: o.paidMinor, completedAt: o.completedAt, ended: o.ended }, windowDays, now);
  return { affiliateId: o.affiliateId, orderId: o.orderId, orderNumber: o.orderNumber, placedAt: o.placedAt, amountMinor: o.keptMinor.toString(), commissionMinor: commission.toString(), paidMinor: o.paidMinor.toString(), dueMinor: s.dueMinor.toString(), status: s.status, selfReferral: o.selfReferral };
}

/** Pending is what is not yet payable; payable is what the next payment would carry (reversals included, never below zero). */
function totalsOf(lines: readonly CommissionLine[]): Totals {
  const sum = (pick: (l: CommissionLine) => bigint): bigint => lines.reduce((total, l) => total + pick(l), 0n);
  const due = sum((l) => BigInt(l.dueMinor));
  return {
    pendingMinor: sum((l) => (l.status === 'pending' ? BigInt(l.commissionMinor) - BigInt(l.paidMinor) : 0n)).toString(),
    payableMinor: (due > 0n ? due : 0n).toString(),
    paidMinor: sum((l) => BigInt(l.paidMinor)).toString(),
  };
}

const settingsOf = async (tx: AffiliateTx): Promise<AffiliateSettings> => (await tx.settings()) ?? DEFAULT_AFFILIATE_SETTINGS;

async function found(tx: AffiliateTx, id: string, lock = false): Promise<AffiliateView> {
  const affiliate = UUID.test(id) ? await tx.affiliate(id.toLowerCase(), lock) : undefined;
  if (affiliate === undefined) throw new AppError('not_found', 'affiliates.not_found');
  return affiliate;
}

async function linesOf(tx: AffiliateTx, id: string | undefined, at: Date): Promise<readonly Computed[]> {
  const window = (await settingsOf(tx)).returnWindowDays;
  return (await tx.orders(id)).map((o) => lineOf(o, window, at));
}

async function statementIn(tx: AffiliateTx, id: string, at: Date): Promise<Statement> {
  const affiliate = await found(tx, id);
  const lines = await linesOf(tx, affiliate.id, at);
  return { affiliate, currency: await tx.currency(), lines, payouts: await tx.payouts(affiliate.id), ...totalsOf(lines) };
}

export function createAffiliateService(deps: { readonly repository: AffiliateRepository; readonly clock?: Clock | undefined; readonly random?: ((size: number) => Uint8Array) | undefined }): AffiliateService {
  const clock = deps.clock ?? systemClock;
  const random = deps.random ?? randomBytes;
  // Async, so a refused scope is a rejected promise like every other refusal.
  async function inStore<T>(actor: Actor | undefined, scope: Scope, fn: (tx: AffiliateTx, who: Who, at: Date) => Promise<T>): Promise<T> {
    const checked = requireScope(actor, actor?.storeId ?? '', scope);
    return deps.repository.inStore(checked.storeId, (tx) => fn(tx, { kind: checked.kind, id: checked.id }, clock.now()));
  }
  async function cleaned(tx: AffiliateTx, input: AffiliateRequest, existing: AffiliateView | undefined): Promise<AffiliateInput> {
    const name = input.name.trim();
    if (name === '' || name.length > 120) throw new AppError('invalid', 'affiliates.name_required');
    if (!RATE.test(input.ratePercent)) throw new AppError('invalid', 'affiliates.rate_invalid');
    const email = (input.email ?? '').trim();
    if (email !== '' && (!/^[^\s@]+@[^\s@]+$/u.test(email) || email.length > 254)) throw new AppError('invalid', 'affiliates.email_invalid');
    const typed = (input.phone ?? '').trim();
    const currency = await tx.currency();
    const phone = typed === '' ? '' : (isCurrencyCode(currency) ? normalizePhoneFor(typed, currency) : null);
    if (phone === null) throw new AppError('invalid', 'affiliates.phone_invalid');
    const code = (input.code ?? '').trim().toLowerCase() || existing?.code || Buffer.from(random(6)).toString('hex');
    if (!CODE.test(code)) throw new AppError('invalid', 'affiliates.code_invalid');
    if (await tx.codeTaken(code, existing?.id)) throw new AppError('conflict', 'affiliates.code_taken');
    return { name, phone, email, code, ratePercent: input.ratePercent, enabled: input.enabled ?? existing?.enabled ?? true };
  }

  return {
    settings: (actor) => inStore(actor, 'read_marketing', settingsOf),
    saveSettings: (actor, input) =>
      inStore(actor, 'write_marketing', async (tx, _who, at) => {
        const ok = Number.isInteger(input.cookieDays) && input.cookieDays >= 1 && input.cookieDays <= 365 && Number.isInteger(input.returnWindowDays) && input.returnWindowDays >= 0 && input.returnWindowDays <= 365;
        if (!ok) throw new AppError('invalid', 'affiliates.settings_invalid');
        await tx.saveSettings(input, at);
        return settingsOf(tx);
      }),
    subdomain: (actor) => inStore(actor, 'read_marketing', async (tx) => (await tx.store()).subdomain),
    list: (actor) =>
      inStore(actor, 'read_marketing', async (tx, _who, at) => {
        const lines = await linesOf(tx, undefined, at);
        const clicks = await tx.clicks(undefined);
        return (await tx.affiliates()).map((a) => {
          const mine = lines.filter((l) => l.affiliateId === a.id);
          return { ...a, ...totalsOf(mine), orders: mine.length, clicks: clicks.get(a.id) ?? 0 };
        });
      }),
    create: (actor, input) =>
      inStore(actor, 'write_marketing', async (tx, who, at) => {
        const id = newId();
        await tx.insert(id, await cleaned(tx, input, undefined), at);
        await tx.audit('affiliate.created', id, who, at);
        return found(tx, id);
      }),
    update: (actor, id, input) =>
      inStore(actor, 'write_marketing', async (tx, who, at) => {
        const existing = await found(tx, id, true);
        await tx.update(existing.id, await cleaned(tx, input, existing));
        await tx.audit('affiliate.updated', existing.id, who, at);
        return found(tx, existing.id);
      }),
    remove: (actor, id) =>
      inStore(actor, 'write_marketing', async (tx, who, at) => {
        const existing = await found(tx, id, true);
        await tx.erase(existing.id, at);
        await tx.audit('affiliate.removed', existing.id, who, at);
      }),
    statement: (actor, id) => inStore(actor, 'read_marketing', (tx, _who, at) => statementIn(tx, id, at)),
    pay: (actor, id, input) =>
      inStore(actor, 'write_marketing', async (tx, who, at) => {
        const reference = (input.reference ?? '').trim();
        if (reference.length > 120) throw new AppError('invalid', 'affiliates.reference_too_long');
        if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.paidOn) || Number.isNaN(Date.parse(`${input.paidOn}T00:00:00Z`)) || input.paidOn > new Date(at.getTime() + 86_400_000).toISOString().slice(0, 10)) throw new AppError('invalid', 'affiliates.date_invalid');
        // The affiliate's row is locked: a second press finds nothing left to pay.
        const affiliate = await found(tx, id, true);
        const lines = (await linesOf(tx, affiliate.id, at)).filter((l) => l.dueMinor !== '0');
        const total = lines.reduce((sum, l) => sum + BigInt(l.dueMinor), 0n);
        if (total <= 0n) throw new AppError('conflict', 'affiliates.nothing_payable');
        const payoutId = newId();
        await tx.insertPayout({ id: payoutId, affiliateId: affiliate.id, reference, paidOn: input.paidOn, amountMinor: total.toString(), currency: await tx.currency(), by: `${who.kind}:${who.id}`.slice(0, 80), at }, lines.map((l) => ({ orderId: l.orderId, amountMinor: BigInt(l.dueMinor) })));
        await tx.audit('affiliate.paid', affiliate.id, who, at);
        return statementIn(tx, affiliate.id, at);
      }),
    issueLink: (actor, id) =>
      inStore(actor, 'write_marketing', async (tx, who, at) => {
        const affiliate = await found(tx, id, true);
        const token = Buffer.from(random(24)).toString('base64url');
        await tx.setPageToken(affiliate.id, tokenHash(token));
        await tx.audit('affiliate.link_issued', affiliate.id, who, at);
        return { token };
      }),
    revokeLink: (actor, id) =>
      inStore(actor, 'write_marketing', async (tx, who, at) => {
        const affiliate = await found(tx, id, true);
        await tx.setPageToken(affiliate.id, null);
        await tx.audit('affiliate.link_revoked', affiliate.id, who, at);
      }),
    async publicStatement(token) {
      if (!TOKEN.test(token)) return undefined;
      const hash = tokenHash(token);
      const ids = await deps.repository.ofPageToken(hash);
      if (ids === undefined) return undefined;
      return deps.repository.inStore(ids.storeId, async (tx) => {
        const s = await statementIn(tx, ids.affiliateId, clock.now());
        const clicks = await tx.clicks(ids.affiliateId);
        return {
          name: s.affiliate.name,
          storeName: (await tx.store()).name,
          currency: s.currency,
          code: s.affiliate.code,
          clicks: clicks.get(ids.affiliateId) ?? 0,
          pendingMinor: s.pendingMinor,
          payableMinor: s.payableMinor,
          paidMinor: s.paidMinor,
          orders: s.lines.map((l) => ({ number: l.orderNumber, date: l.placedAt, amountMinor: l.amountMinor, commissionMinor: l.commissionMinor, status: l.status })),
        };
      });
    },
    visit: (storeId, code, count) => (CODE.test(code) ? deps.repository.visit(storeId, code, count, clock.now()) : Promise.resolve(undefined)),
    attachCart: (storeId, cartTokenHash, code, seenAt) => (CODE.test(code) ? deps.repository.attachCart(storeId, cartTokenHash, code, seenAt, clock.now()) : Promise.resolve()),
  };
}
