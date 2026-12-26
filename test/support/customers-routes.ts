// The customers module's merchant route plugin with test doubles for its use cases, for the generated route
// tests (TEN-4, TEN-5, SEC-3, PLT-1, PLT-3). The doubles answer a fixed value and never touch a database: what
// the routes do with the real use cases is asked over HTTP in test/customers/routes.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { customersRoutes, type CustomersApi } from '../../src/modules/customers/http/customers-routes.ts';
import type { CustomerDetail, CustomerSummary, SegmentView } from '../../src/modules/customers/index.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const SUMMARY: CustomerSummary = {
  id: ID,
  phone: '+966500000000',
  name: 'double',
  email: '',
  tags: [],
  marketingConsent: 'unknown',
  ordersCount: 0,
  spentMinor: '0',
  lastOrderAt: null,
  erased: false,
  createdAt: WHEN,
};
const DETAIL: CustomerDetail = { ...SUMMARY, notes: '', language: 'ar', consentAt: null, consentSource: null, addresses: [], orders: [], segments: [] };
const SEGMENT: SegmentView = { id: ID, name: 'double', rules: {}, members: 0, createdAt: WHEN };

const CUSTOMERS_DOUBLE: CustomersApi = {
  listCustomers: () => Promise.resolve({ items: [SUMMARY], next: undefined }),
  getCustomer: () => Promise.resolve(DETAIL),
  updateCustomer: () => Promise.resolve(DETAIL),
  customerOfOrder: () => Promise.resolve({ customer: SUMMARY, risk: null }),
  listSegments: () => Promise.resolve([SEGMENT]),
  createSegment: () => Promise.resolve(SEGMENT),
  updateSegment: () => Promise.resolve(SEGMENT),
  deleteSegment: () => Promise.resolve(),
};

export const CUSTOMERS_ROUTE_PLUGINS: readonly RoutePlugin[] = [customersRoutes({ customers: CUSTOMERS_DOUBLE })];
