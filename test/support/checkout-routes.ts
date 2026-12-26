// The checkout module's merchant route plugin with test doubles for its use cases,
// for the generated route tests (TEN-4, TEN-5, SEC-3, PLT-1, PLT-3). The doubles
// answer a fixed value and never touch a database: what the routes do with the
// real use cases is asked over HTTP in test/checkout/*.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { merchantRoutes, type MerchantApi } from '../../src/modules/checkout/http/merchant-routes.ts';
import { shippingRoutes } from '../../src/modules/checkout/http/shipping-routes.ts';
import type { AreaView, CheckoutSettingsView, CouponView, MethodView, ShippingSetup, ZoneView } from '../../src/modules/checkout/index.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const COUPON: CouponView = {
  id: ID, code: 'DOUBLE', title: '', kind: 'percent', percent: '10', amountMinor: null, buyQuantity: null, getQuantity: null, getPercent: null, scope: 'order', scopeIds: [], combinable: false,
  automatic: false, active: true, maxUses: null, usedCount: 0, startsAt: null, expiresAt: null, minSubtotalMinor: null, minQuantity: null, firstOrderOnly: false, segmentId: null, perCustomerLimit: null, createdAt: WHEN,
};
const ZONE: ZoneView = { id: ID, nameAr: '', nameEn: 'double', feeMinor: '0', freeThresholdMinor: null, active: true, createdAt: WHEN };
const SETTINGS: CheckoutSettingsView = { codFeeEnabled: false, codFeeMinor: '0', activeZones: 1 };

const CHECKOUT_DOUBLE: MerchantApi = {
  listCoupons: () => Promise.resolve({ items: [COUPON], next: undefined }),
  getCoupon: () => Promise.resolve(COUPON),
  createCoupon: () => Promise.resolve(COUPON),
  updateCoupon: () => Promise.resolve(COUPON),
  deleteCoupon: () => Promise.resolve(),
  listAbandonedCarts: () => Promise.resolve({ items: [], next: undefined, summary: { abandoned: 0, recovered: 0, recoveredOrders: 0 } }),
  listZones: () => Promise.resolve({ items: [ZONE], next: undefined }),
  getZone: () => Promise.resolve(ZONE),
  createZone: () => Promise.resolve(ZONE),
  updateZone: () => Promise.resolve(ZONE),
  deleteZone: () => Promise.resolve(),
  getCheckoutSettings: () => Promise.resolve(SETTINGS),
  saveCheckoutSettings: () => Promise.resolve(SETTINGS),
  listPaymentMethods: () => Promise.resolve({ methods: [] }),
  savePaymentMethods: () => Promise.resolve({ methods: [] }),
};

const METHOD: MethodView = { id: ID, zoneId: ID, nameAr: '', nameEn: 'double', kind: 'fixed', feeMinor: '0', freeThresholdMinor: null, bands: [], active: true, position: 0 };
const AREA: AreaView = { id: ID, zoneId: ID, country: 'SA', region: '', city: '' };
const LOCATION = { id: ID, nameAr: '', nameEn: 'double', address: '', phone: '', active: true, archived: false, hours: [] };
const SLOT = { id: ID, kind: 'delivery', locationId: null, date: '2030-01-01', starts: '09:00', ends: '10:00', capacity: 1, booked: 0, active: true } as const;

const SHIPPING_DOUBLE: ShippingSetup = {
  listMethods: () => Promise.resolve([METHOD]),
  createMethod: () => Promise.resolve(METHOD),
  updateMethod: () => Promise.resolve(METHOD),
  deleteMethod: () => Promise.resolve(),
  listAreas: () => Promise.resolve([AREA]),
  addArea: () => Promise.resolve(AREA),
  removeArea: () => Promise.resolve(),
  listLocations: () => Promise.resolve([LOCATION]),
  createLocation: () => Promise.resolve(LOCATION),
  updateLocation: () => Promise.resolve(LOCATION),
  deleteLocation: () => Promise.resolve(),
  listSlots: () => Promise.resolve([SLOT]),
  createSlots: () => Promise.resolve([SLOT]),
  updateSlot: () => Promise.resolve(),
};

export const CHECKOUT_ROUTE_PLUGINS: readonly RoutePlugin[] = [merchantRoutes({ checkout: CHECKOUT_DOUBLE }), shippingRoutes({ checkout: { shipping: SHIPPING_DOUBLE } })];
