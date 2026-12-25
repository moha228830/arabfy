// The merchant's customers (spec 18.6): the list with its search and segments, one customer with their addresses and
// orders, the notes, tags and consent, and the customer card of an order with the cash-on-delivery risk.
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { parsePatch, type CustomerPatchInput } from '../domain/input.ts';
import { scoreCodRisk } from '../domain/risk.ts';
import { parseRules } from '../domain/segments.ts';
import type { CustomerDetail, CustomerPage, CustomerSummary, OrderCustomerView } from '../domain/types.ts';
import { asActor, isUuid, knownId, type CustomersContext } from './context.ts';
import type { CustomerRow, CustomersTx } from './ports.ts';

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const ORDERS_SHOWN = 50;

export interface ListInput {
  readonly search?: string | undefined;
  readonly segmentId?: string | undefined;
  readonly tag?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

function summaryOf(row: CustomerRow): CustomerSummary {
  return {
    id: row.id,
    phone: row.phone,
    name: row.name,
    email: row.email,
    tags: row.tags,
    marketingConsent: row.marketingConsent,
    ordersCount: row.ordersCount,
    spentMinor: row.spentMinor,
    lastOrderAt: row.lastOrderAt,
    erased: row.erased,
    createdAt: row.createdAt,
  };
}

function encodeCursor(row: CustomerRow): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
}

function decodeCursor(text: string): { readonly createdAt: Date; readonly id: string } {
  const [at = '', id = ''] = Buffer.from(text, 'base64url').toString('utf8').split('|');
  const createdAt = new Date(at);
  if (Number.isNaN(createdAt.getTime()) || !isUuid(id)) throw new AppError('invalid', 'customers.cursor_invalid');
  return { createdAt, id };
}

export function listCustomers(ctx: CustomersContext, actor: Actor | undefined, input: ListInput): Promise<CustomerPage<CustomerSummary>> {
  const limit = input.limit ?? DEFAULT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new AppError('invalid', 'customers.limit_invalid');
  const search = input.search?.trim();
  if (search !== undefined && search.length > 100) throw new AppError('invalid', 'customers.search_invalid');
  const after = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
  return asActor(ctx, actor, 'read_customers', async (tx) => {
    let segment;
    if (input.segmentId !== undefined) {
      const found = await tx.segment(knownId(input.segmentId, 'customers.segment_not_found'));
      if (found === undefined) throw new AppError('not_found', 'customers.segment_not_found');
      segment = parseRules(found.rules);
    }
    const rows = await tx.list({ search: search === '' ? undefined : search, segment, tag: input.tag?.trim() || undefined, after, limit: limit + 1 });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return { items: items.map(summaryOf), next: rows.length > limit && last !== undefined ? encodeCursor(last) : undefined };
  });
}

async function detailOf(tx: CustomersTx, row: CustomerRow): Promise<CustomerDetail> {
  const [addresses, orders, segments] = await Promise.all([tx.addresses(row.id), tx.orders(row.id, ORDERS_SHOWN), tx.segments()]);
  const parsed = segments.map((s) => ({ id: s.id, name: s.name, rules: parseRules(s.rules) }));
  const inside = new Set(await tx.segmentsOf(row.id, parsed));
  return {
    ...summaryOf(row),
    notes: row.notes,
    language: row.language,
    consentAt: row.consentAt,
    consentSource: row.consentSource,
    addresses,
    orders,
    segments: parsed.filter((s) => inside.has(s.id)).map((s) => ({ id: s.id, name: s.name })),
  };
}

export function getCustomer(ctx: CustomersContext, actor: Actor | undefined, id: string): Promise<CustomerDetail> {
  return asActor(ctx, actor, 'read_customers', async (tx) => {
    const row = await tx.get(knownId(id, 'customers.not_found'));
    if (row === undefined) throw new AppError('not_found', 'customers.not_found');
    return detailOf(tx, row);
  });
}

export function updateCustomer(ctx: CustomersContext, actor: Actor | undefined, id: string, input: CustomerPatchInput): Promise<CustomerDetail> {
  const patch = parsePatch(input);
  return asActor(ctx, actor, 'write_customers', async (tx, _who, at) => {
    const customerId = knownId(id, 'customers.not_found');
    const before = await tx.get(customerId);
    if (before === undefined) throw new AppError('not_found', 'customers.not_found');
    // A person who was erased has nothing left to write on.
    if (before.erased) throw new AppError('conflict', 'customers.erased');
    if (!(await tx.patch(customerId, patch, at))) throw new AppError('not_found', 'customers.not_found');
    const row = await tx.get(customerId);
    if (row === undefined) throw new AppError('internal', 'customers.vanished');
    return detailOf(tx, row);
  });
}

/** The customer of an order and, for an order paid on delivery, how risky it looks. Informs the merchant; changes nothing. */
export function customerOfOrder(ctx: CustomersContext, actor: Actor | undefined, orderId: string): Promise<OrderCustomerView> {
  return asActor(ctx, actor, 'read_customers', async (tx) => {
    const subject = await tx.orderSubject(knownId(orderId, 'customers.order_not_found'));
    if (subject === undefined) throw new AppError('not_found', 'customers.order_not_found');
    const row = subject.customerId === null ? undefined : await tx.get(subject.customerId);
    const risk = subject.paymentMethod === 'cod' ? scoreCodRisk(await tx.riskFacts(subject), subject) : null;
    return { customer: row === undefined ? null : summaryOf(row), risk };
  });
}
