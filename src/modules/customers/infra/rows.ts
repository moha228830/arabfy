import type { Consent, CustomerAddress, CustomerOrder } from '../domain/types.ts';
import type { CustomerRow } from '../application/ports.ts';

export interface CustomerDbRow {
  readonly id: string;
  readonly phone: string;
  readonly name: string;
  readonly email: string;
  readonly language: string;
  readonly notes: string;
  readonly tags: string[];
  readonly marketing_consent: string;
  readonly marketing_consent_at: Date | null;
  readonly marketing_consent_source: string | null;
  readonly erased_at: Date | null;
  readonly created_at: Date;
  readonly orders_count: number | null;
  readonly spent_minor: string | null;
  readonly last_order_at: Date | null;
}

function consentOf(value: string): Consent {
  return value === 'yes' || value === 'no' ? value : 'unknown';
}

export function customerOf(row: CustomerDbRow): CustomerRow {
  return {
    id: row.id,
    phone: row.phone,
    name: row.name,
    email: row.email,
    tags: row.tags,
    marketingConsent: consentOf(row.marketing_consent),
    ordersCount: row.orders_count ?? 0,
    spentMinor: row.spent_minor ?? '0',
    lastOrderAt: row.last_order_at,
    erased: row.erased_at !== null,
    createdAt: row.created_at,
    notes: row.notes,
    language: row.language,
    consentAt: row.marketing_consent_at,
    consentSource: row.marketing_consent_source,
  };
}

export interface AddressDbRow {
  readonly id: string;
  readonly city: string;
  readonly line1: string;
  readonly line2: string;
  readonly notes: string;
  readonly last_used_at: Date;
}

export const addressOf = (row: AddressDbRow): CustomerAddress => ({ id: row.id, city: row.city, line1: row.line1, line2: row.line2, notes: row.notes, lastUsedAt: row.last_used_at });

export interface OrderDbRow {
  readonly id: string;
  readonly number: string;
  readonly status: string;
  readonly payment_method: string;
  readonly total_minor: string;
  readonly currency: string;
  readonly created_at: Date;
}

export const orderOf = (row: OrderDbRow): CustomerOrder => ({
  id: row.id,
  number: Number(row.number),
  status: row.status,
  paymentMethod: row.payment_method,
  totalMinor: row.total_minor,
  currency: row.currency,
  createdAt: row.created_at,
});
