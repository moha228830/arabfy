// A segment is a rule the merchant writes about customers (spec 18.6, CUS-4). One pure function says whether a
// customer is in it; the customers list does the same in SQL (infra/segment-sql.ts), and a test holds the two to
// the same answer. Every condition present must hold (they are joined by "and"); a rule with none holds for all.
import { AppError } from '../../../kernel/errors.ts';

/** What a rule reads of a customer. The orders' money is bigint minor units of the store's currency. */
export interface CustomerFacts {
  readonly ordersCount: number;
  readonly spentMinor: bigint;
  readonly lastOrderAt: Date | null;
  readonly tags: readonly string[];
  readonly cities: readonly string[];
}

export interface SegmentRules {
  readonly ordersMin?: number;
  readonly ordersMax?: number;
  readonly spentMinMinor?: bigint;
  readonly spentMaxMinor?: bigint;
  /** The last order was before this moment (a customer with no order never matches). */
  readonly lastOrderBefore?: Date;
  readonly lastOrderAfter?: Date;
  readonly tag?: string;
  readonly city?: string;
}

/** The rule as it is stored and sent: plain JSON, money and dates as text. */
export interface SegmentRulesJson {
  readonly ordersMin?: number | undefined;
  readonly ordersMax?: number | undefined;
  readonly spentMinMinor?: string | undefined;
  readonly spentMaxMinor?: string | undefined;
  readonly lastOrderBefore?: string | undefined;
  readonly lastOrderAfter?: string | undefined;
  readonly tag?: string | undefined;
  readonly city?: string | undefined;
}

const MINOR = /^\d{1,15}$/u;
const KEYS: ReadonlySet<string> = new Set(['ordersMin', 'ordersMax', 'spentMinMinor', 'spentMaxMinor', 'lastOrderBefore', 'lastOrderAfter', 'tag', 'city']);
const MAX_ORDERS = 1_000_000;

function bad(code = 'customers.segment_rules_invalid'): AppError {
  return new AppError('invalid', code);
}

function count(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_ORDERS) throw bad();
  return value;
}

function minor(value: unknown): bigint | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !MINOR.test(value)) throw bad();
  return BigInt(value);
}

function moment(value: unknown): Date | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw bad();
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) throw bad();
  return at;
}

function word(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw bad();
  const text = value.trim();
  if (text === '' || text.length > 60) throw bad();
  return text;
}

/** The rule from what was stored or sent; anything that is not the shape above is refused. */
export function parseRules(raw: unknown): SegmentRules {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw bad();
  const given: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(raw));
  for (const key of Object.keys(given)) if (!KEYS.has(key)) throw bad();
  const rules: { -readonly [K in keyof SegmentRules]: SegmentRules[K] } = {};
  const ordersMin = count(given['ordersMin']);
  const ordersMax = count(given['ordersMax']);
  const spentMin = minor(given['spentMinMinor']);
  const spentMax = minor(given['spentMaxMinor']);
  const before = moment(given['lastOrderBefore']);
  const after = moment(given['lastOrderAfter']);
  const tag = word(given['tag']);
  const city = word(given['city']);
  if (ordersMin !== undefined) rules.ordersMin = ordersMin;
  if (ordersMax !== undefined) rules.ordersMax = ordersMax;
  if (spentMin !== undefined) rules.spentMinMinor = spentMin;
  if (spentMax !== undefined) rules.spentMaxMinor = spentMax;
  if (before !== undefined) rules.lastOrderBefore = before;
  if (after !== undefined) rules.lastOrderAfter = after;
  if (tag !== undefined) rules.tag = tag;
  if (city !== undefined) rules.city = city;
  if (ordersMin !== undefined && ordersMax !== undefined && ordersMin > ordersMax) throw bad();
  if (spentMin !== undefined && spentMax !== undefined && spentMin > spentMax) throw bad();
  if (before !== undefined && after !== undefined && after.getTime() >= before.getTime()) throw bad();
  return rules;
}

export function rulesToJson(rules: SegmentRules): SegmentRulesJson {
  return {
    ...(rules.ordersMin === undefined ? {} : { ordersMin: rules.ordersMin }),
    ...(rules.ordersMax === undefined ? {} : { ordersMax: rules.ordersMax }),
    ...(rules.spentMinMinor === undefined ? {} : { spentMinMinor: rules.spentMinMinor.toString() }),
    ...(rules.spentMaxMinor === undefined ? {} : { spentMaxMinor: rules.spentMaxMinor.toString() }),
    ...(rules.lastOrderBefore === undefined ? {} : { lastOrderBefore: rules.lastOrderBefore.toISOString() }),
    ...(rules.lastOrderAfter === undefined ? {} : { lastOrderAfter: rules.lastOrderAfter.toISOString() }),
    ...(rules.tag === undefined ? {} : { tag: rules.tag }),
    ...(rules.city === undefined ? {} : { city: rules.city }),
  };
}

/** Tags and cities are compared without case or edge spaces: "VIP" and " vip " are one. */
export const sameWord = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export function matchesSegment(rules: SegmentRules, facts: CustomerFacts): boolean {
  if (rules.ordersMin !== undefined && facts.ordersCount < rules.ordersMin) return false;
  if (rules.ordersMax !== undefined && facts.ordersCount > rules.ordersMax) return false;
  if (rules.spentMinMinor !== undefined && facts.spentMinor < rules.spentMinMinor) return false;
  if (rules.spentMaxMinor !== undefined && facts.spentMinor > rules.spentMaxMinor) return false;
  if (rules.lastOrderBefore !== undefined && (facts.lastOrderAt === null || facts.lastOrderAt.getTime() >= rules.lastOrderBefore.getTime())) return false;
  if (rules.lastOrderAfter !== undefined && (facts.lastOrderAt === null || facts.lastOrderAt.getTime() <= rules.lastOrderAfter.getTime())) return false;
  const tag = rules.tag;
  if (tag !== undefined && !facts.tags.some((t) => sameWord(t, tag))) return false;
  const city = rules.city;
  if (city !== undefined && !facts.cities.some((c) => sameWord(c, city))) return false;
  return true;
}
