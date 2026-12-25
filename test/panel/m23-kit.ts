// Shared by the m23 panel browser tests (customers, discounts, abandoned carts): the answers a store of customers
// gets from the server, and a small in-test server that records every call so what the screens SEND is checked
// exactly. Everything here is made up.
import type { BrowserContext, Route } from 'playwright';

export interface Call {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly body: unknown;
}

export const AT = '2030-01-05T10:00:00.000Z';

export const CUSTOMER = {
  id: 'cu1', phone: '+966500000001', name: 'سارة العلي', email: 'sara@example.test', tags: ['vip'], marketingConsent: 'unknown', ordersCount: 3, spentMinor: '45000', lastOrderAt: AT, erased: false, createdAt: AT,
};
export const CUSTOMER_B = { ...CUSTOMER, id: 'cu2', phone: '+966500000002', name: 'Omar Test', email: '', tags: [], ordersCount: 0, spentMinor: '0', lastOrderAt: null };

export const DETAIL = {
  ...CUSTOMER,
  notes: 'تحب التوصيل مساءً',
  language: 'ar',
  consentAt: null,
  consentSource: null,
  addresses: [{ id: 'a1', city: 'الرياض', line1: 'شارع الملك فهد، مبنى 12', line2: '', notes: 'الدور الثاني', lastUsedAt: AT }],
  orders: [{ id: 'o1', number: 1001, status: 'completed', paymentMethod: 'cod', totalMinor: '15000', currency: 'SAR', createdAt: AT }],
  segments: [{ id: 'sg1', name: 'العملاء الدائمون' }],
};

export const SEGMENT = { id: 'sg1', name: 'العملاء الدائمون', rules: { ordersMin: 2, spentMinMinor: '10000' }, members: 4, createdAt: AT };

export const RISK_HIGH = {
  score: 70,
  level: 'high',
  reasons: [
    { code: 'returned_orders', count: 2, points: 40 },
    { code: 'phone_pattern', count: 0, points: 20 },
    { code: 'completed_orders', count: 1, points: -5 },
  ],
};

export const CART = {
  id: 'ct1',
  phone: '+966500000003',
  email: 'noura@example.test',
  abandonedAt: AT,
  recoveryPath: '/cart/recover/abcDEF123_-tokenTOKEN1',
  currency: 'SAR',
  valueMinor: '25000',
  lines: [
    { variantId: 'v1', titleAr: 'شمعة لافندر', titleEn: 'Lavender candle', variantTitleAr: 'كبيرة', variantTitleEn: 'Large', quantity: 2, unitPriceMinor: '12500' },
  ],
  recoveredAt: null,
  recoveredOrderId: null,
};

/** What a recorded body is as an object (a body that is not one is empty). */
export function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

/** How light a colour the browser reported as `rgb(...)` or `rgba(...)` is: 0 black, 1 white. */
export function luminanceOf(css: string): number {
  const [r = 0, g = 0, b = 0] = (css.match(/[\d.]+/gu) ?? []).slice(0, 3).map(Number);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function json(route: Route, status: number, body?: unknown): Promise<void> {
  return route.fulfill(body === undefined ? { status } : { status, contentType: 'application/json', body: JSON.stringify(body) });
}

/** The routes of the panel the m23 screens call, answered by `answer` (which gets the path without the store prefix). */
export async function serveM23(context: BrowserContext, calls: Call[], answer: (call: Call, route: Route) => Promise<boolean> | boolean): Promise<void> {
  await context.route(/\/v1\/stores\/[^/]+\/(sales|coupons|abandoned-carts|catalog|profile)(\/|\?|$)/u, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const raw = request.postData();
    const call: Call = { method: request.method(), path: url.pathname.replace(/^\/v1\/stores\/[^/]+/u, ''), query: url.search, body: raw === null ? undefined : (JSON.parse(raw) as unknown) };
    calls.push(call);
    if (await answer(call, route)) return;
    await json(route, 404, { code: 'not_found', message: call.path });
  });
}
