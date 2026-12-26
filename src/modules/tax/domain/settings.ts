// A store's tax settings (spec 18.8): what it charges and who it invoices as. Every rate and rule is data the merchant (and the
// accountant who reviews it) can change; nothing here is a constant of the code except the defaults of a new store.
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { rateHundredths, type TaxTerms } from './calc.ts';

export const TAX_COUNTRIES = ['SA', 'EG'] as const;
export type TaxCountry = (typeof TAX_COUNTRIES)[number];
export const TAX_CLASSES = ['standard', 'exempt'] as const;
export type TaxClass = (typeof TAX_CLASSES)[number];

const COUNTRY_OF_CURRENCY: Readonly<Record<string, TaxCountry>> = { SAR: 'SA', EGP: 'EG' };
const DEFAULT_RATE: Readonly<Record<TaxCountry, string>> = { SA: '15', EG: '14' };

export interface TaxSettings {
  readonly registered: boolean;
  readonly country: TaxCountry | null;
  readonly taxNumber: string;
  readonly rate: string;
  readonly pricesIncludeTax: boolean;
  readonly taxShipping: boolean;
  readonly taxCodFee: boolean;
  readonly sellerNameAr: string;
  readonly sellerNameEn: string;
  readonly sellerAddressAr: string;
  readonly sellerAddressEn: string;
}

/** The tax country of a store's currency; none for a currency tax is not charged in. */
export function countryOf(currency: string): TaxCountry | null {
  return COUNTRY_OF_CURRENCY[currency] ?? null;
}

/** What a store that never set anything has: not registered, with the defaults it would start from. */
export function defaultSettings(currency: string): TaxSettings {
  const country = countryOf(currency);
  return {
    registered: false,
    country,
    taxNumber: '',
    rate: country === null ? '0' : DEFAULT_RATE[country],
    pricesIncludeTax: true,
    taxShipping: true,
    taxCodFee: true,
    sellerNameAr: '',
    sellerNameEn: '',
    sellerAddressAr: '',
    sellerAddressEn: '',
  };
}

const NUMBER_FORMAT: Readonly<Record<TaxCountry, RegExp>> = { SA: /^3[0-9]{13}3$/u, EG: /^[0-9]{9}$/u };

export function validTaxNumber(country: TaxCountry, value: string): boolean {
  return NUMBER_FORMAT[country].test(value);
}

const MAX_TEXT = 300;

/**
 * The settings as a store may keep them, or the refusal. A registered store has a country that matches its currency, a tax number of
 * that country's shape, a rate, and a legal name and address (the Arabic ones in Saudi Arabia). A store that is not registered keeps
 * whatever it typed, checked for shape only.
 */
export function checkSettings(currency: string, settings: TaxSettings): TaxSettings {
  rateHundredths(settings.rate);
  for (const text of [settings.sellerNameAr, settings.sellerNameEn, settings.sellerAddressAr, settings.sellerAddressEn]) {
    if (text.length > MAX_TEXT) throw new AppError('invalid', 'tax.text_too_long');
  }
  const country = countryOf(currency);
  if (settings.registered) {
    if (country === null || !isCurrencyCode(currency)) throw new AppError('invalid', 'tax.currency_unsupported');
    if (settings.country !== country) throw new AppError('invalid', 'tax.country_mismatch');
    if (!validTaxNumber(country, settings.taxNumber)) throw new AppError('invalid', 'tax.number_invalid');
    if (settings.sellerNameAr.trim() === '' || settings.sellerAddressAr.trim() === '') throw new AppError('invalid', 'tax.seller_required');
  } else if (settings.taxNumber !== '' && settings.country !== null && !validTaxNumber(settings.country, settings.taxNumber)) {
    throw new AppError('invalid', 'tax.number_invalid');
  }
  return settings;
}

/** What a cart is priced with, or none: a store that is not registered charges no tax. */
export function termsOf(settings: TaxSettings): TaxTerms | undefined {
  if (!settings.registered) return undefined;
  return { rate: settings.rate, inclusive: settings.pricesIncludeTax, taxDelivery: settings.taxShipping, taxCodFee: settings.taxCodFee };
}

/** The seller as an order and its invoice freeze it. */
export interface Seller {
  readonly country: TaxCountry;
  readonly taxNumber: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly addressAr: string;
  readonly addressEn: string;
}

/** The terms and the seller a registered store prices with. */
export interface TaxSetup {
  readonly terms: TaxTerms;
  readonly seller: Seller;
}

export function setupOf(settings: TaxSettings): TaxSetup | undefined {
  const terms = termsOf(settings);
  if (terms === undefined || settings.country === null) return undefined;
  return {
    terms,
    seller: { country: settings.country, taxNumber: settings.taxNumber, nameAr: settings.sellerNameAr, nameEn: settings.sellerNameEn, addressAr: settings.sellerAddressAr, addressEn: settings.sellerAddressEn },
  };
}
