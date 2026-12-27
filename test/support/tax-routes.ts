// The tax module's merchant route plugin with test doubles for its use cases, for the generated route tests (TEN-4, TEN-5, SEC-3,
// PLT-1, PLT-3). The doubles answer a fixed value and never touch a database: what the routes do with the real use cases is asked
// over HTTP in test/tax/routes.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { taxRoutes, type TaxApi } from '../../src/modules/tax/http/tax-routes.ts';
import type { CreditNoteView, InvoiceView, TaxSettingsView } from '../../src/modules/tax/index.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const SETTINGS: TaxSettingsView = {
  registered: false,
  country: 'SA',
  taxNumber: '',
  rate: '15',
  pricesIncludeTax: true,
  taxShipping: true,
  taxCodFee: true,
  sellerNameAr: '',
  sellerNameEn: '',
  sellerAddressAr: '',
  sellerAddressEn: '',
  currency: 'SAR',
  supported: true,
  updatedAt: null,
};
const INVOICE: InvoiceView = {
  id: ID,
  number: 'INV-000001',
  orderId: ID,
  orderNumber: 1,
  issuedAt: WHEN,
  currency: 'SAR',
  paymentMethod: 'cod',
  country: 'SA',
  taxNumber: '300000000000003',
  seller: { nameAr: 'double', nameEn: '', addressAr: 'double', addressEn: '' },
  buyer: { name: 'double', phone: '', address: '' },
  rate: '15',
  inclusive: true,
  lines: [],
  subtotalMinor: '0',
  discountMinor: '0',
  deliveryMinor: '0',
  deliveryTaxMinor: '0',
  codFeeMinor: '0',
  codFeeTaxMinor: '0',
  taxMinor: '0',
  taxAddedMinor: '0',
  totalMinor: '0',
  qr: null,
};
const NOTE: CreditNoteView = { id: ID, number: 'CN-000001', invoiceId: ID, invoiceNumber: 'INV-000001', orderId: ID, kind: 'partial', reason: '', issuedAt: WHEN, currency: 'SAR', lines: [], shippingMinor: '0', totalMinor: '0', taxMinor: '0' };

const TAX_DOUBLE: TaxApi = {
  settings: () => Promise.resolve(SETTINGS),
  saveSettings: () => Promise.resolve(SETTINGS),
  productClasses: () => Promise.resolve({}),
  setProductClass: (_actor, productId, taxClass) => Promise.resolve({ productId, taxClass }),
  listInvoices: () => Promise.resolve({ items: [INVOICE], nextCursor: null }),
  getInvoice: () => Promise.resolve(INVOICE),
  listCreditNotes: () => Promise.resolve({ items: [NOTE], nextCursor: null }),
  getCreditNote: () => Promise.resolve(NOTE),
  documentsOfOrder: () => Promise.resolve({ invoice: INVOICE, creditNotes: [NOTE] }),
};

export const TAX_ROUTE_PLUGINS: readonly RoutePlugin[] = [taxRoutes({ tax: TAX_DOUBLE })];
