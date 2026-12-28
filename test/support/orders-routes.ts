// The orders module's merchant route plugin with test doubles for its use cases, for the
// generated route tests (TEN-4, TEN-5, SEC-3, PLT-1, PLT-3). The doubles answer a fixed value
// and never touch a database: what the routes do with the real use cases is asked over HTTP in
// test/orders/routes.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { ordersRoutes, type OrdersApi } from '../../src/modules/orders/http/orders-routes.ts';
import { shipmentRoutes, type ShipmentsApi } from '../../src/modules/orders/http/shipment-routes.ts';
import type { ReturnView } from '../../src/modules/orders/index.ts';
import type { BlockedPhone, OrderDetail, OrderPage, OrderSettings } from '../../src/modules/orders/index.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const ORDER: OrderDetail = {
  id: ID,
  number: 1001,
  channel: 'online_store',
  status: 'pending_confirmation',
  fulfilmentStatus: 'unfulfilled',
  paymentStatus: 'pending',
  paymentMethod: 'cod',
  deliveryAttempts: 0,
  currency: 'SAR',
  subtotalMinor: '0',
  discountMinor: '0',
  deliveryMinor: '0',
  codFeeMinor: '0',
  totalMinor: '0',
  zoneId: null,
  zoneName: { ar: '', en: '' },
  zoneFeeMinor: null,
  delivery: { mode: 'delivery', method: { ar: '', en: '' }, rateKind: 'fixed', pickup: null, slot: null },
  paymentMethodName: { ar: 'الدفع عند الاستلام', en: 'Cash on delivery' },
  couponId: null,
  customer: { name: 'double', phone: '+966500000000', email: '' },
  language: 'ar',
  address: { city: '', line1: '', line2: '', notes: '' },
  courier: { name: '', trackingNumber: '' },
  lines: [],
  shipments: [],
  shipmentActions: {},
  confirmDeadline: WHEN,
  confirmedAt: null,
  completedAt: null,
  refund: null,
  restocked: false,
  returnOutcome: null,
  version: 1,
  createdAt: WHEN,
  updatedAt: WHEN,
  phoneReturns: 0,
  allowedActions: [],
  correctionsClosed: false,
  overdue: false,
};
const PAGE: OrderPage = { items: [], next: undefined, limit: 50 };
const SETTINGS: OrderSettings = { confirmTimeoutHours: 24, lineQuantityCap: 10, autoConfirm: false, manualPaymentInstructions: '', manualPaymentInstructionsEn: '', whatsappButton: false, whatsappNumber: '' };
const BLOCKED: BlockedPhone = { id: ID, phone: '+966500000000', reason: '', createdAt: WHEN };

const ORDERS_DOUBLE: OrdersApi = {
  listOrders: () => Promise.resolve(PAGE),
  getOrder: () => Promise.resolve(ORDER),
  orderHistory: () => Promise.resolve([]),
  perform: () => Promise.resolve(ORDER),
  refundOrder: () => Promise.resolve({ refund: { id: ID, amountMinor: '1', shippingMinor: '0', reason: '', actor: { kind: 'owner', id: ID }, at: WHEN, lines: [] }, refundableMinor: '0' }),
  paymentLedger: () => Promise.resolve({ currency: 'SAR', entries: [], refunds: [], netCapturedMinor: '0', refundedMinor: '0', refundableMinor: '0', giftRefundableMinor: '0' }),
  orderSheet: () => Promise.resolve({ order: ORDER, notAnInvoice: { ar: '', en: 'double' } }),
  whatsappLink: () => Promise.resolve({ url: 'https://wa.me/966500000000', message: '' }),
  collectionList: () => Promise.resolve({ currency: null, totalDueMinor: '0', orders: [] }),
  getSettings: () => Promise.resolve(SETTINGS),
  updateSettings: () => Promise.resolve(SETTINGS),
  listBlocked: () => Promise.resolve([BLOCKED]),
  blockPhone: () => Promise.resolve(BLOCKED),
  unblockPhone: () => Promise.resolve(),
  eraseShopper: () => Promise.resolve({ orders: 0 }),
};

const RETURN: ReturnView = {
  id: ID, number: 1, status: 'requested', reason: '', decisionNote: '', refundShippingMinor: '0', refundId: null, refundedMinor: '0',
  requestedBy: { kind: 'owner', id: ID }, requestedAt: WHEN, decidedAt: null, receivedAt: null, lines: [],
};
const SHIPMENTS_DOUBLE: ShipmentsApi = {
  performShipment: () => Promise.resolve(ORDER),
  splitShipment: () => Promise.resolve(ORDER),
  mergeShipments: () => Promise.resolve(ORDER),
  createWaybill: () => Promise.resolve(ORDER),
  cancelWaybill: () => Promise.resolve(ORDER),
  refreshTracking: () => Promise.resolve(ORDER),
  printLabel: () => Promise.resolve({ contentType: 'application/pdf', bytes: new Uint8Array() }),
  carrierSettlements: () => Promise.resolve({ carriers: [], settlements: [] }),
  recordSettlement: () => Promise.resolve({ id: ID, carrierApp: 'fake', amountMinor: '1', currency: 'SAR', settledOn: '2030-01-01', reference: '', parcelCount: 1, createdAt: WHEN }),
  requestReturn: () => Promise.resolve(RETURN),
  decideReturn: () => Promise.resolve(RETURN),
  receiveReturn: () => Promise.resolve(RETURN),
  listReturns: () => Promise.resolve([RETURN]),
};

export const ORDERS_ROUTE_PLUGINS: readonly RoutePlugin[] = [ordersRoutes({ orders: ORDERS_DOUBLE }), shipmentRoutes({ orders: SHIPMENTS_DOUBLE })];
