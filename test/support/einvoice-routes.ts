// The e-invoicing module's merchant route plugin with test doubles for its use cases, for the generated route tests (TEN-4, TEN-5, SEC-3, PLT-1,
// PLT-3). The doubles answer a fixed value and never touch a database: what the routes do with the real use cases is asked
// over HTTP in test/zatca/routes.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { einvoiceRoutes, type EinvoiceApi } from '../../src/modules/einvoice/http/einvoice-routes.ts';
import type { UnitView } from '../../src/modules/einvoice/application/views.ts';

const UNIT: UnitView = { eligible: false, seller: { taxNumber: '', nameAr: '', nameEn: '' }, unit: null };

const EINVOICE_DOUBLE: EinvoiceApi = {
  unit: () => Promise.resolve(UNIT),
  saveDetails: () => Promise.resolve(UNIT),
  requestCsid: () => Promise.resolve(UNIT),
  runChecks: () => Promise.resolve(UNIT),
  activate: () => Promise.resolve(UNIT),
  renew: () => Promise.resolve(UNIT),
  submissions: () => Promise.resolve({ items: [], nextCursor: null }),
  statusOf: () => Promise.resolve({}),
  attention: () => Promise.resolve({ rejected: 0, overdue: 0, pending: 0 }),
};

export const EINVOICE_ROUTE_PLUGINS: readonly RoutePlugin[] = [einvoiceRoutes({ einvoice: EINVOICE_DOUBLE })];
