// Small helpers the carrier apps share (spec 18.7.1). No state, no outside reach.
import type { AppRuntime } from '../modules/apps/index.ts';
import type { CarrierParcel } from '../modules/orders/index.ts';
import { minorAsNumber } from './common.ts';

/** The currencies of the countries the carrier apps serve, all with two digits after the point. */
const TWO_DIGITS: readonly string[] = ['EGP', 'SAR'];

/** The number a carrier's JSON wants for an amount of minor units: `12550n` EGP is `125.5`. Refuses a currency it does not know. */
export function decimalOf(minor: bigint, currency: string): number {
  if (!TWO_DIGITS.includes(currency)) throw new RangeError('currency not served');
  minorAsNumber(minor);
  const text = minor.toString().padStart(3, '0');
  return Number(`${text.slice(0, -2)}.${text.slice(-2)}`);
}

/** The value of a header whatever the case of its name. */
export function headerOf(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  return Object.entries(headers).find(([key]) => key.toLowerCase() === wanted)?.[1];
}

/** First and last name from one text; the last is a dash when the shopper wrote one word (carriers want both). */
export function namesOf(full: string): { readonly first: string; readonly last: string } {
  const parts = full.trim().split(/\s+/u).filter((p) => p !== '');
  const [first = '-', ...rest] = parts;
  return { first, last: rest.length === 0 ? '-' : rest.join(' ') };
}

/** What the parcel holds, in a line: titles with their quantities. */
export function itemsText(parcel: CarrierParcel): string {
  return parcel.items.map((i) => `${i.title} x${String(i.quantity)}`).join(', ').slice(0, 200);
}

/** The setting of a store, or throws before any call is made when the merchant has not set it. */
export function settingOf(runtime: AppRuntime, key: string): string {
  const value = runtime.settings[key];
  if (value === undefined || value === '') throw new Error(`${runtime.appId} is not set up`);
  return value;
}

/** The key of a store, or throws before any call is made. */
export function secretOf(runtime: AppRuntime, key: string): string {
  const value = runtime.secrets[key];
  if (value === undefined || value === '') throw new Error(`${runtime.appId} is not set up`);
  return value;
}

export const MS_PER_MINUTE = 60_000;
