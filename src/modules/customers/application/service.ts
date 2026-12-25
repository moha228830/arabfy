// The customers module's use cases, wired to one repository and one clock. The panel's routes call these.
import type { Actor } from '../../../kernel/actor.ts';
import type { CustomerPatchInput } from '../domain/input.ts';
import type { CustomerDetail, CustomerPage, CustomerSummary, OrderCustomerView, SegmentView } from '../domain/types.ts';
import { contextOf, type CustomersDeps } from './context.ts';
import { customerOfOrder, getCustomer, listCustomers, updateCustomer, type ListInput } from './customers.ts';
import { createSegment, deleteSegment, listSegments, updateSegment, type SegmentInput } from './segments.ts';

export interface CustomersService {
  listCustomers(actor: Actor | undefined, input: ListInput): Promise<CustomerPage<CustomerSummary>>;
  getCustomer(actor: Actor | undefined, id: string): Promise<CustomerDetail>;
  updateCustomer(actor: Actor | undefined, id: string, input: CustomerPatchInput): Promise<CustomerDetail>;
  customerOfOrder(actor: Actor | undefined, orderId: string): Promise<OrderCustomerView>;
  listSegments(actor: Actor | undefined): Promise<readonly SegmentView[]>;
  createSegment(actor: Actor | undefined, input: SegmentInput): Promise<SegmentView>;
  updateSegment(actor: Actor | undefined, id: string, input: SegmentInput): Promise<SegmentView>;
  deleteSegment(actor: Actor | undefined, id: string): Promise<void>;
}

export function createCustomersService(deps: CustomersDeps): CustomersService {
  const ctx = contextOf(deps);
  return {
    listCustomers: (actor, input) => listCustomers(ctx, actor, input),
    getCustomer: (actor, id) => getCustomer(ctx, actor, id),
    updateCustomer: (actor, id, input) => updateCustomer(ctx, actor, id, input),
    customerOfOrder: (actor, orderId) => customerOfOrder(ctx, actor, orderId),
    listSegments: (actor) => listSegments(ctx, actor),
    createSegment: (actor, input) => createSegment(ctx, actor, input),
    updateSegment: (actor, id, input) => updateSegment(ctx, actor, id, input),
    deleteSegment: (actor, id) => deleteSegment(ctx, actor, id),
  };
}
