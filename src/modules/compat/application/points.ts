// The AI balance and its statement (spec 13.3, 12.6): the account's monthly cap less what the one
// ledger counts for the month, in the page's units (1000 to the dollar). There is no top-up in
// the first release, so none is offered; nothing here is kept apart from the ledger.
import type { Principal } from '../../../kernel/actor.ts';
import { statementPage } from '../../studio/index.ts';
import type { CompatDeps } from './deps.ts';
import { stringField, bodyOf } from './input.ts';
import { Refusal } from './refusal.ts';
import * as words from '../domain/studio-messages.ts';
import { PLANS_ANSWER } from './empty-answers.ts';
import { studioOf } from './studio-access.ts';
import type { CompatStudio, ModelTier } from './studio-port.ts';

/** The page counts 1000 units to the dollar; the ledger counts a million micro-dollars. */
const MICRO_PER_UNIT = 1000n;

const units = (micro: bigint): number => Number(micro / MICRO_PER_UNIT);

export async function readPoints(deps: CompatDeps, principal: Principal): Promise<unknown> {
  // Without a studio there is no balance to show, and the page draws none.
  if (deps.studio === undefined) return {};
  const balance = await deps.studio.balance(principal.id, deps.clock.now());
  return {
    topups: [],
    balance: { balance: units(balance.leftMicroUsd) },
    // The plan's credit for the month (spec 13.2): the page shows what is left of it, with no way to buy more.
    monthly: units(balance.capMicroUsd),
    display: { unit: 'usd' },
    welcome: 'none',
    buildFloor: deps.studio.buildFloorUnits,
    imagePoints: 0,
    payments: false,
  };
}

const STATEMENT_NOTES = { model: '', image: 'توليد صورة' } as const;

export async function readStatement(deps: CompatDeps, principal: Principal, before: number): Promise<unknown> {
  if (deps.studio === undefined) return { rows: [], folded: 0 };
  const studio = studioOf(deps);
  const left = (await studio.balance(principal.id, deps.clock.now())).leftMicroUsd;
  const page = await statementPage(studio.statement, principal.id, before);
  // What came after each row is what the balance had not yet lost: the newer rows are added back.
  const newer = before === 0 ? [] : await studio.statement.rows(principal.id, 0, before);
  let after = left + newer.reduce((sum, row) => sum + row.costMicroUsd, 0n);
  const rows = page.rows.map((row) => {
    const shown = {
      at: row.at.getTime(),
      reason: 'usage',
      projectId: row.storeId,
      units: -units(row.costMicroUsd),
      balanceAfter: units(after),
      ...(STATEMENT_NOTES[row.kind] === '' ? {} : { note: STATEMENT_NOTES[row.kind] }),
    };
    after += row.costMicroUsd;
    return shown;
  });
  return { rows, folded: 0, ...(page.next === undefined ? {} : { next: page.next }) };
}

export function readTiers(deps: CompatDeps): { tiers: readonly ModelTier[]; defaults: Record<string, string> } {
  if (deps.studio === undefined) return { tiers: [], defaults: {} };
  const { defaultTierId } = deps.studio;
  return { tiers: deps.studio.tiers, defaults: { dsh: defaultTierId, 'dsh-fast': defaultTierId, 'dsh-pro': defaultTierId } };
}

/** The tier a store picked, when it is still one the platform offers; otherwise the platform's default. */
export function tierOf(studio: CompatStudio, picked: string | undefined): string {
  return picked !== undefined && studio.tiers.some((tier) => tier.id === picked) ? picked : studio.defaultTierId;
}

/** The tier each store asked for, kept per store. The relay enforces the one model the platform is set to (spec 12.6), so this is a note, not a switch. */
export async function chooseTier(deps: CompatDeps, storeId: string, raw: unknown): Promise<{ tierId: string }> {
  const studio = studioOf(deps);
  const tierId = stringField(bodyOf(raw), 'tierId')?.trim() ?? '';
  if (!studio.tiers.some((tier) => tier.id === tierId)) throw new Refusal(400, words.TIER_UNKNOWN);
  await studio.tierChoices.set(storeId, tierId);
  return { tierId };
}

/** The one hosting the platform has: the shared, free one. The publish steps need a plan to be current before they go on. */
const FREE_PLAN = {
  id: 'sawiha',
  label: 'سويها',
  priceYearUsd: 0,
  priceHalfYearUsd: 0,
  priceMonthUsd: 0,
  customDomain: false,
  includes: ['موقعك على عنوان سويها', 'يعمل دائمًا بلا إعداد'],
  action: 'unavailable',
} as const;

/** Nothing is sold, so the lists are empty; with the studio on, the free hosting is the plan the site is on. */
export function readPlans(deps: CompatDeps): unknown {
  if (deps.studio === undefined) return PLANS_ANSWER;
  return { ...PLANS_ANSWER, plans: [FREE_PLAN], current: FREE_PLAN.id, freeOffered: true };
}
