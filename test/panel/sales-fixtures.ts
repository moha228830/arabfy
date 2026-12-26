// What /v1 answers for the sales screens (src/modules/orders and checkout, as the routes send them), shared by
// the tests that draw the screens and the ones that drive them in a browser.
const AT = '2030-01-05T10:00:00.000Z';

export function summary(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'o1',
    number: 1001,
    status: 'pending_confirmation',
    fulfilmentStatus: 'unfulfilled',
    paymentStatus: 'pending',
    paymentMethod: 'cod',
    currency: 'SAR',
    totalMinor: '15000',
    customerName: 'سارة العلي',
    phone: '+966500000001',
    itemCount: 2,
    overdue: false,
    createdAt: AT,
    ...over,
  };
}

export function detail(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'o1',
    number: 1001,
    channel: 'online_store',
    status: 'confirmed',
    fulfilmentStatus: 'unfulfilled',
    paymentStatus: 'collected',
    paymentMethod: 'manual',
    deliveryAttempts: 0,
    currency: 'SAR',
    subtotalMinor: '14000',
    discountMinor: '1000',
    deliveryMinor: '1500',
    codFeeMinor: '0',
    totalMinor: '14500',
    zoneId: 'z1',
    zoneName: { ar: 'جدة', en: 'Jeddah' },
    zoneFeeMinor: '1500',
    paymentMethodName: { ar: 'دفع يدوي (تحويل)', en: 'Manual payment (transfer)' },
    couponId: null,
    customer: { name: 'سارة العلي', phone: '+966500000001', email: 'sara@example.com' },
    language: 'ar',
    address: { city: 'جدة', line1: 'شارع الأمير سلطان', line2: '', notes: 'الدور الثاني' },
    courier: { name: '', trackingNumber: '' },
    lines: [
      { id: 'l1', variantId: 'v1', productId: 'p1', quantity: 2, unitPriceMinor: '7000', lineTotalMinor: '14000', titleAr: 'قميص قطني', titleEn: 'Cotton shirt', variantTitleAr: 'أزرق / M', variantTitleEn: 'Blue / M', sku: 'SH-1' },
    ],
    confirmDeadline: AT,
    confirmedAt: AT,
    completedAt: null,
    refund: null,
    restocked: false,
    returnOutcome: null,
    version: 3,
    createdAt: AT,
    updatedAt: AT,
    phoneReturns: 0,
    delivery: { mode: 'delivery', method: { ar: '', en: '' }, rateKind: 'fixed', pickup: null, slot: null },
    shipments: [] as unknown[],
    shipmentActions: {},
    allowedActions: ['prepare', 'ship', 'cancel'],
    correctionsClosed: false,
    overdue: false,
    ...over,
  };
}

export const HISTORY = [
  { at: AT, actorKind: 'shopper', actorId: 'checkout', machine: 'order', from: null, to: 'pending_confirmation', action: 'create', reason: '' },
  { at: '2030-01-05T11:00:00.000Z', actorKind: 'owner', actorId: 'a1', machine: 'order', from: 'pending_confirmation', to: 'confirmed', action: 'confirm', reason: '' },
];

export const ORDER_SETTINGS = { confirmTimeoutHours: 24, lineQuantityCap: 10, autoConfirm: false, manualPaymentInstructions: 'حوّل المبلغ إلى الحساب', manualPaymentInstructionsEn: 'Transfer to the account', whatsappButton: false, whatsappNumber: '' };

export const ZONE = { id: 'z1', nameAr: 'جدة', nameEn: 'Jeddah', feeMinor: '1500', freeThresholdMinor: '30000', active: true, createdAt: AT };
export const COUPON = {
  id: 'c1', code: 'WELCOME10', title: '', kind: 'percent', percent: '10', amountMinor: null, buyQuantity: null, getQuantity: null, getPercent: null, scope: 'order', scopeIds: [] as string[],
  combinable: false, automatic: false, active: true, maxUses: 100, usedCount: 3, startsAt: null, expiresAt: '2030-12-31T23:59:59.000Z', minSubtotalMinor: null, minQuantity: null,
  firstOrderOnly: false, segmentId: null, perCustomerLimit: null, createdAt: AT,
};
export const BLOCKED = { id: 'b1', phone: '+966500000009', reason: 'مرتجعات متكررة', createdAt: AT };

/** The order sheet as the server sends it: the order without what the buttons need (`allowedActions`, `correctionsClosed`, `overdue`). */
export function sheetOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  const { allowedActions: _actions, correctionsClosed: _closed, overdue: _overdue, shipmentActions: _buttons, ...order } = detail(over);
  return { order, notAnInvoice: { ar: 'ليست فاتورة ضريبية', en: 'Not a tax invoice' } };
}

/** What the payment methods route answers for a store that set nothing: cash on delivery and the transfer on, the card waiting for a gateway. */
export interface MethodsAnswer {
  readonly methods: readonly { readonly method: string; readonly enabled: boolean; readonly minTotalMinor: string | null; readonly maxTotalMinor: string | null; readonly feeMinor: string; readonly needsGateway: boolean; readonly version: number }[];
}

export const METHODS: MethodsAnswer = {
  methods: [
    { method: 'cod', enabled: true, minTotalMinor: null, maxTotalMinor: null, feeMinor: '0', needsGateway: false, version: 0 },
    { method: 'manual', enabled: true, minTotalMinor: null, maxTotalMinor: null, feeMinor: '0', needsGateway: false, version: 0 },
    { method: 'card', enabled: false, minTotalMinor: null, maxTotalMinor: null, feeMinor: '0', needsGateway: true, version: 0 },
  ],
};
