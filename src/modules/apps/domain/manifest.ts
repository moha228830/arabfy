// What an app is, as data (spec 18.4, APP-1). Every app of this repository has ONE manifest, fixed in code: the framework
// lists, installs and checks apps by it and by nothing else. A manifest says what the app is for (its kind), what the
// merchant fills in (its fields), what it needs of the platform (the events it hears), who may use it (plans, countries,
// currencies) and which addresses it may call.
import type { PlanCode } from '../../plans/index.ts';

export const APP_KINDS = ['payment', 'shipping', 'tax_invoice', 'notifications', 'tracking'] as const;
export type AppKind = (typeof APP_KINDS)[number];

export function isAppKind(value: string): value is AppKind {
  return (APP_KINDS as readonly string[]).includes(value);
}

export interface Words {
  readonly ar: string;
  readonly en: string;
}

/** One thing the merchant fills in. A `secret` field is a key: sealed when saved and never shown again. */
export interface AppField {
  /** Lower case letters, digits and `_`: the name it is kept under. */
  readonly key: string;
  readonly label: Words;
  readonly secret: boolean;
  readonly required: boolean;
  /** The longest value accepted, up to 500 (up to 4000 for a managed field, which holds a key or a certificate the app was given). */
  readonly maxLength: number;
  /** A shape the value must have (a regular expression source), e.g. a key's prefix. */
  readonly pattern?: string;
  /** What to show under the field: where to find it in the provider's dashboard. */
  readonly help?: Words;
  /** Set by the app's own onboarding (a key it made, a certificate it was given), never typed by the merchant: the panel does not list it and the settings route refuses it. */
  readonly managed?: boolean;
}

export interface AppManifest {
  /** Lower case letters, digits and `_`. */
  readonly id: string;
  readonly kind: AppKind;
  readonly name: Words;
  readonly description: Words;
  readonly fields: readonly AppField[];
  /** The notification events it listens for (informational for the panel and for the inbound entry's allow list). */
  readonly events: readonly string[];
  /** The plans that allow it (a plan must also allow the kind). */
  readonly plans: readonly PlanCode[];
  /** ISO 3166 alpha-2 of the countries it serves. */
  readonly countries: readonly string[];
  /** ISO 4217 of the currencies it takes. */
  readonly currencies: readonly string[];
  /** The only hosts it may call. */
  readonly hosts: readonly string[];
  /** For a payment app: the payment method it takes. */
  readonly method?: 'card';
  /** For a shipping app: false when the carrier sends no notifications, so the base asks it about open parcels on a timer (spec 18.7.1). Absent means it pushes. */
  readonly push?: boolean;
  /** The provider checks the notification address with a GET the app answers (spec 18.16). */
  readonly verifiesByGet?: boolean;
}

const ID = /^[a-z][a-z0-9_]{0,39}$/u;
const FIELD_KEY = /^[a-z][a-z0-9_]{0,39}$/u;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/u;

/** The regular expression a field's pattern says, or undefined when it is not one. */
export function patternOf(source: string): RegExp | undefined {
  try {
    return new RegExp(source, 'u');
  } catch {
    return undefined;
  }
}

/** Why a manifest is not acceptable; empty when it is. The catalogue refuses to start with one that is not. */
export function manifestProblems(manifest: AppManifest): string[] {
  const problems: string[] = [];
  const say = (text: string): void => void problems.push(`${manifest.id}: ${text}`);
  if (!ID.test(manifest.id)) say('the id is not lower case letters, digits and _');
  if (manifest.name.ar.trim() === '' || manifest.name.en.trim() === '' || manifest.description.ar.trim() === '' || manifest.description.en.trim() === '') say('name and description need both languages');
  if (manifest.kind === 'payment' && manifest.method === undefined) say('a payment app names the method it takes');
  if (manifest.kind !== 'payment' && manifest.method !== undefined) say('only a payment app has a method');
  if (manifest.kind !== 'shipping' && manifest.push !== undefined) say('only a shipping app says whether it pushes');
  if (manifest.countries.length === 0 || manifest.countries.some((c) => !/^[A-Z]{2}$/u.test(c))) say('countries are ISO codes, at least one');
  if (manifest.currencies.length === 0 || manifest.currencies.some((c) => !/^[A-Z]{3}$/u.test(c))) say('currencies are ISO codes, at least one');
  if (manifest.plans.length === 0) say('at least one plan allows it');
  if (manifest.hosts.length === 0 || manifest.hosts.some((h) => !HOST.test(h))) say('hosts are bare names of hosts, at least one');
  const keys = new Set<string>();
  for (const field of manifest.fields) {
    if (!FIELD_KEY.test(field.key)) say(`field ${field.key} has a bad key`);
    if (keys.has(field.key)) say(`field ${field.key} appears twice`);
    keys.add(field.key);
    if (field.label.ar.trim() === '' || field.label.en.trim() === '') say(`field ${field.key} needs a label in both languages`);
    if (!Number.isInteger(field.maxLength) || field.maxLength < 1 || field.maxLength > (field.managed === true ? 4000 : 500)) say(`field ${field.key} has a bad maxLength`);
    if (field.pattern !== undefined && patternOf(field.pattern) === undefined) say(`field ${field.key} has a pattern that is not a regular expression`);
    if (field.managed === true && (field.required || !field.secret)) say(`field ${field.key} is managed, so it is a key that is not required`);
  }
  if (manifest.fields.filter((f) => f.secret).length === 0 && manifest.kind === 'payment') say('a payment app has a key to keep');
  return problems;
}

/** The secret fields' names in the secrets store: one per field, under the app. */
export const secretName = (appId: string, field: string): string => `app.${appId}.${field}`;

const COUNTRY_OF_CURRENCY: Readonly<Record<string, string>> = { KWD: 'KW', BHD: 'BH', OMR: 'OM', QAR: 'QA', SAR: 'SA', AED: 'AE', EGP: 'EG' };

/** The country a store sells in, read from its currency (a store has no other country yet); undefined for a currency of no one country. */
export function countryOfCurrency(currency: string): string | undefined {
  return COUNTRY_OF_CURRENCY[currency];
}

/** Whether the app serves a store that sells in this currency. */
export function servesCurrency(manifest: AppManifest, currency: string): boolean {
  const country = countryOfCurrency(currency);
  return country !== undefined && manifest.countries.includes(country) && manifest.currencies.includes(currency);
}
