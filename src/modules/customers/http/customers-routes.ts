// The merchant's customer routes (spec 18.6): the list and one customer, their notes, tags and consent, the
// segments, and the customer card of an order with its cash-on-delivery risk. Every one is a `store` route (another
// store's id is a 404 before the handler runs, TEN-4), and the scope in the declaration is the scope the use case
// demands again. They sit under /sales beside the orders' own.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { CustomersService } from '../application/service.ts';

export type CustomersApi = CustomersService;

const READ = { kind: 'store', scope: 'read_customers', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_customers', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/sales';

const ID = z.string().max(64);
const CUSTOMER_PARAMS = z.object({ customerId: ID });
const SEGMENT_PARAMS = z.object({ segmentId: ID });
const ORDER_PARAMS = z.object({ orderId: ID });
const LIST = z.object({
  search: z.string().max(200).optional(),
  segment: ID.optional(),
  tag: z.string().max(60).optional(),
  limit: z.coerce.number().int().optional(),
  cursor: z.string().max(200).optional(),
});
const PATCH = z.strictObject({
  notes: z.string().max(5000).optional(),
  tags: z.array(z.string().max(100)).max(100).optional(),
  marketingConsent: z.string().max(20).optional(),
  consentSource: z.string().max(20).optional(),
});
const SEGMENT = z.strictObject({ name: z.string().max(200), rules: z.record(z.string(), z.unknown()) });

export function customersRoutes({ customers }: { readonly customers: CustomersApi }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${BASE}/customers`, READ, ({ actor, request }) => {
      const q = parseInput(LIST, request.query);
      return customers.listCustomers(actor, { search: q.search, segmentId: q.segment, tag: q.tag, limit: q.limit, cursor: q.cursor });
    });
    routes.get(`${BASE}/customers/:customerId`, READ, ({ actor, request }) => customers.getCustomer(actor, parseInput(CUSTOMER_PARAMS, request.params).customerId));
    routes.patch(`${BASE}/customers/:customerId`, WRITE, ({ actor, request }) => customers.updateCustomer(actor, parseInput(CUSTOMER_PARAMS, request.params).customerId, parseInput(PATCH, request.body)));

    routes.get(`${BASE}/segments`, READ, ({ actor }) => customers.listSegments(actor));
    routes.post(`${BASE}/segments`, WRITE, async ({ actor, request, reply }) => reply.code(201).send(await customers.createSegment(actor, parseInput(SEGMENT, request.body))));
    routes.put(`${BASE}/segments/:segmentId`, WRITE, ({ actor, request }) => customers.updateSegment(actor, parseInput(SEGMENT_PARAMS, request.params).segmentId, parseInput(SEGMENT, request.body)));
    routes.delete(`${BASE}/segments/:segmentId`, WRITE, async ({ actor, request }) => {
      await customers.deleteSegment(actor, parseInput(SEGMENT_PARAMS, request.params).segmentId);
    });

    routes.get(`${BASE}/orders/:orderId/customer`, READ, ({ actor, request }) => customers.customerOfOrder(actor, parseInput(ORDER_PARAMS, request.params).orderId));
  };
}
