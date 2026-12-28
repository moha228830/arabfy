// Every call the panel makes to /v1, typed. One group per area of the panel, each method one route of
// docs/design/permissions.md. A store id and every other id in a path is encoded, so a value that came
// from the address bar can never change which route is called.
import './zod-setup.ts';
import { z } from 'zod';
import { createAccountApi } from './account-api.ts';
import { createBulkApi } from './bulk-api.ts';
import { createCatalogApi } from './catalog-api.ts';
import { createStaffApi } from './staff-api.ts';
import { createDevelopersApi } from './developers-api.ts';
import { createSecurityApi } from './security-api.ts';
import { createActivityApi } from './activity-api.ts';
import { createCustomersApi } from './customers-api.ts';
import { createRewardsApi } from './rewards-api.ts';
import { createEngagementApi } from './engagement-api.ts';
import { createThemeEditorApi } from './theme-editor-api.ts';
import { createHomeApi } from './home-api.ts';
import type { Http } from './http.ts';
import { createAppsApi } from './apps-api.ts';
import { createPaymentsApi } from './payments-api.ts';
import { createShippingApi } from './shipping-api.ts';
import { createPlanApi, type Download } from './plan-api.ts';
import { createTaxApi } from './tax-api.ts';
import { createReportsApi } from './reports-api.ts';
import { createTrafficApi } from './traffic-api.ts';
import { createMarketingApi } from './marketing-api.ts';
import { createEinvoiceApi } from './einvoice-api.ts';
import { BlockedPhone, CheckoutSettings, CollectionList, CouponPage, HistoryEntry, OrderDetail, OrderPage, OrderSettings, OrderSheet, PaymentLedger, RefundResult, WhatsappLink, ZonePage, Coupon, Zone, type RefundBody } from './sales-schemas.ts';
import { Account, DeleteOutcome, EntryState, Collection, ContentType, Entry, EntryPage, FormDescription, Location, MediaItem, MediaPage, type OptionDef, Product, ProductPage, SearchHit, StockView, StoreSummary, SubmissionPage } from './schemas.ts';

const e = encodeURIComponent;
const List = <T extends z.ZodType>(item: T) => z.array(item);

export interface ProductText {
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly descriptionAr?: string;
  readonly descriptionEn?: string;
  readonly seoTitleAr?: string;
  readonly seoTitleEn?: string;
  readonly seoDescriptionAr?: string;
  readonly seoDescriptionEn?: string;
  readonly brand?: string;
  readonly tags?: readonly string[];
  readonly publishAt?: string | null;
  readonly unpublishAt?: string | null;
  readonly preorder?: boolean;
  readonly preorderExpectedOn?: string | null;
  readonly soldByWeight?: boolean;
  readonly unitAr?: string;
  readonly unitEn?: string;
  readonly quantityStep?: number;
  readonly minQuantity?: number;
  readonly maxQuantity?: number | null;
}
export interface NewProduct extends ProductText {
  readonly handle?: string;
}
export interface VariantChange {
  readonly priceMinor?: string;
  readonly compareAtMinor?: string | null;
  readonly sku?: string | null;
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly disabled?: boolean;
  readonly costMinor?: string | null;
  readonly barcode?: string;
  readonly weightGrams?: number | null;
  readonly imageId?: string | null;
}
export interface ImageAlt {
  readonly altAr?: string;
  readonly altEn?: string;
}
export interface ImageAttach extends ImageAlt {
  readonly mediaId: string;
}
export interface CollectionText {
  readonly titleAr?: string;
  readonly titleEn?: string;
  readonly descriptionAr?: string;
  readonly descriptionEn?: string;
  readonly handle?: string;
  readonly status?: string;
  readonly parentId?: string | null;
  readonly kind?: 'manual' | 'smart';
  readonly conditions?: { readonly match: 'all' | 'any'; readonly rules: readonly Readonly<Record<string, unknown>>[] };
}
export interface StockChange {
  readonly locationId?: string;
  readonly available: number;
  readonly lowThreshold?: number;
}
/** A count changed by what the person added or took, against the version they saw (the server refuses an old one with 409). */
export interface StockAdjust {
  readonly locationId?: string;
  readonly delta: number;
  readonly expectedVersion: number;
}
export interface FieldInput {
  readonly key: string;
  readonly type: string;
  readonly itemType?: string;
  readonly refType?: string;
  readonly labelAr: string;
  readonly labelEn: string;
  readonly required?: boolean;
  readonly hidden?: boolean;
}
export interface TypeBody {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly fields: readonly FieldInput[];
}
export interface EntryBody {
  readonly values: Readonly<Record<string, unknown>>;
  readonly status?: string;
  readonly position?: number;
}
export interface PageQuery {
  readonly page?: number;
  readonly pageSize?: number;
}
export interface FileToUpload {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly filename: string;
  readonly contentType: string;
}

export interface OrderQuery {
  readonly status?: string;
  readonly fulfilmentStatus?: string;
  readonly paymentStatus?: string;
  readonly phone?: string;
  readonly number?: number;
  readonly overdue?: boolean;
  /** Only the orders still waiting for confirmation after the last reminder. */
  readonly lateConfirm?: boolean;
  /** Part of the customer's name. */
  readonly name?: string;
  /** Orders made from this instant (included) to that one (not included), as ISO text. */
  readonly createdFrom?: string;
  readonly createdBefore?: string;
  readonly limit?: number;
  /** The `next` of the page before. */
  readonly after?: string;
}
/** What an order action may carry: only the fields of the route it is sent to (the server refuses any other). */
export interface ActionBody {
  readonly reason?: string;
  readonly refundedToCustomer?: boolean;
  readonly restock?: boolean;
  readonly courierName?: string;
  readonly trackingNumber?: string;
}
export type OrderAction = 'confirm' | 'reject' | 'cancel' | 'prepare' | 'ship' | 'deliver' | 'fail' | 'retry' | 'back' | 'collect' | 'fix_uncollect' | 'fix_undeliver' | 'return_after';
export interface OrderSettingsChange {
  readonly confirmTimeoutHours?: number;
  readonly lineQuantityCap?: number;
  readonly autoConfirm?: boolean;
  readonly manualPaymentInstructions?: string;
  readonly manualPaymentInstructionsEn?: string;
  readonly whatsappButton?: boolean;
  readonly whatsappNumber?: string;
}
export interface CouponBody {
  readonly code: string | null;
  readonly kind: string;
  readonly percent: string | null;
  readonly amountMinor: string | null;
  readonly maxUses: number | null;
  readonly expiresAt: string | null;
  /** Only what the merchant set beyond the plain coupon is sent (spec 10.2, 18.6): the rest keeps the server's default. */
  readonly title?: string;
  readonly buyQuantity?: number;
  readonly getQuantity?: number;
  readonly getPercent?: string;
  readonly scope?: string;
  readonly scopeIds?: readonly string[];
  readonly combinable?: boolean;
  readonly automatic?: boolean;
  readonly active?: boolean;
  readonly startsAt?: string;
  readonly minSubtotalMinor?: string;
  readonly minQuantity?: number;
  readonly firstOrderOnly?: boolean;
  readonly segmentId?: string;
  readonly perCustomerLimit?: number;
}
export interface ZoneBody {
  readonly nameAr?: string;
  readonly nameEn?: string;
  readonly feeMinor: string;
  readonly freeThresholdMinor: string | null;
  readonly active: boolean;
}

/** The route of each action: the table of moves names three of them differently from the buttons. */
const ACTION_PATH: Readonly<Record<OrderAction, string>> = {
  confirm: 'confirm',
  reject: 'reject',
  cancel: 'cancel',
  prepare: 'prepare',
  ship: 'ship',
  deliver: 'deliver',
  fail: 'fail',
  retry: 'retry',
  back: 'return-to-merchant',
  collect: 'collect',
  fix_uncollect: 'uncollect',
  fix_undeliver: 'undeliver',
  return_after: 'return',
};

const store = (storeId: string): string => `/v1/stores/${e(storeId)}`;
const catalog = (storeId: string): string => `${store(storeId)}/catalog`;
const inventory = (storeId: string): string => `${store(storeId)}/inventory`;
const content = (storeId: string): string => `${store(storeId)}/content`;
const product = (storeId: string, productId: string): string => `${catalog(storeId)}/products/${e(productId)}`;
const sales = (storeId: string): string => `${store(storeId)}/sales`;
const order = (storeId: string, orderId: string): string => `${sales(storeId)}/orders/${e(orderId)}`;
const type = (storeId: string, handle: string): string => `${content(storeId)}/types/${e(handle)}`;

/** The download is the panel's authenticated fetch of a path as a file; a screen that needs none can leave it out. */
const NO_DOWNLOAD: Download = () => Promise.reject(new Error('this api has no download'));

export function createApi(http: Http, download: Download = NO_DOWNLOAD) {
  return {
    plan: createPlanApi(http),
    tax: createTaxApi(http, download),
    reports: createReportsApi(http),
    traffic: createTrafficApi(http),
    marketing: createMarketingApi(http),
    einvoice: createEinvoiceApi(http),
    ...createAccountApi(http),
    ...createStaffApi(http),
    developers: createDevelopersApi(http),
    ...createRewardsApi(http),
    ...createSecurityApi(http),
    ...createActivityApi(http),
    ...createCustomersApi(http),
    ...createEngagementApi(http),
    ...createBulkApi(http),
    ...createCatalogApi(http),
    themeEditor: createThemeEditorApi(http),
    ...createHomeApi(http),
    ...createPaymentsApi(http),
    ...createShippingApi(http),
    ...createAppsApi(http),
    account: {
      me: () => http.json('GET', '/v1/account', { schema: Account }),
      adminEntry: () => http.json('GET', '/v1/impersonation', { schema: EntryState }),
      /** The platform team leaves: ends the entry the token in hand belongs to. */
      leaveEntry: () => http.empty('DELETE', '/v1/impersonation'),
    },
    stores: {
      list: () => http.json('GET', '/v1/stores', { schema: List(StoreSummary) }),
      pause: (storeId: string) => http.json('POST', `/v1/stores/${e(storeId)}/pause`, { schema: StoreSummary }),
      resume: (storeId: string) => http.json('POST', `/v1/stores/${e(storeId)}/resume`, { schema: StoreSummary }),
    },
    products: {
      list: (storeId: string, query: { readonly status?: string; readonly limit?: number; readonly after?: string }) =>
        http.json('GET', `${catalog(storeId)}/products`, { query, schema: ProductPage }),
      search: (storeId: string, q: string) => http.json('GET', `${catalog(storeId)}/search`, { query: { q }, schema: List(SearchHit) }),
      get: (storeId: string, productId: string) => http.json('GET', product(storeId, productId), { schema: Product }),
      create: (storeId: string, body: NewProduct) => http.json('POST', `${catalog(storeId)}/products`, { body, schema: Product }),
      update: (storeId: string, productId: string, body: ProductText) => http.json('PATCH', product(storeId, productId), { body, schema: Product }),
      publish: (storeId: string, productId: string) => http.json('POST', `${product(storeId, productId)}/publish`, { schema: Product }),
      archive: (storeId: string, productId: string) => http.json('POST', `${product(storeId, productId)}/archive`, { schema: Product }),
      /** Deletes a product no order names; one an order names is archived instead (`outcome` says which). */
      remove: (storeId: string, productId: string) => http.json('DELETE', product(storeId, productId), { schema: DeleteOutcome }),
      duplicate: (storeId: string, productId: string) => http.json('POST', `${product(storeId, productId)}/duplicate`, { schema: Product }),
      changeHandle: (storeId: string, productId: string, handle: string) => http.json('PUT', `${product(storeId, productId)}/handle`, { body: { handle }, schema: Product }),
      setOptions: (storeId: string, productId: string, options: readonly OptionDef[]) =>
        http.json('PUT', `${product(storeId, productId)}/options`, { body: { options }, schema: Product }),
      generateVariants: (storeId: string, productId: string, body: { readonly priceMinor: string; readonly compareAtMinor?: string }) =>
        http.json('POST', `${product(storeId, productId)}/variants/generate`, { body, schema: Product }),
      updateVariant: (storeId: string, productId: string, variantId: string, body: VariantChange) =>
        http.json('PATCH', `${product(storeId, productId)}/variants/${e(variantId)}`, { body, schema: Product }),
      attachImage: (storeId: string, productId: string, body: ImageAttach) => http.json('POST', `${product(storeId, productId)}/images`, { body, schema: Product }),
      updateImage: (storeId: string, productId: string, imageId: string, body: ImageAlt) =>
        http.json('PATCH', `${product(storeId, productId)}/images/${e(imageId)}`, { body, schema: Product }),
      reorderImages: (storeId: string, productId: string, imageIds: readonly string[]) =>
        http.json('PUT', `${product(storeId, productId)}/images/order`, { body: { imageIds }, schema: Product }),
      detachImage: (storeId: string, productId: string, imageId: string) => http.json('DELETE', `${product(storeId, productId)}/images/${e(imageId)}`, { schema: Product }),
    },
    collections: {
      list: (storeId: string) => http.json('GET', `${catalog(storeId)}/collections`, { schema: List(Collection) }),
      create: (storeId: string, body: CollectionText) => http.json('POST', `${catalog(storeId)}/collections`, { body, schema: Collection }),
      update: (storeId: string, collectionId: string, body: CollectionText) => http.json('PATCH', `${catalog(storeId)}/collections/${e(collectionId)}`, { body, schema: Collection }),
      setProducts: (storeId: string, collectionId: string, productIds: readonly string[]) =>
        http.json('PUT', `${catalog(storeId)}/collections/${e(collectionId)}/products`, { body: { productIds }, schema: Collection }),
    },
    stock: {
      locations: (storeId: string) => http.json('GET', `${inventory(storeId)}/locations`, { schema: List(Location) }),
      get: (storeId: string, variantId: string) => http.json('GET', `${inventory(storeId)}/variants/${e(variantId)}`, { schema: StockView }),
      set: (storeId: string, variantId: string, body: StockChange) => http.json('PUT', `${inventory(storeId)}/variants/${e(variantId)}/levels`, { body, schema: StockView }),
      adjust: (storeId: string, variantId: string, body: StockAdjust) => http.json('POST', `${inventory(storeId)}/variants/${e(variantId)}/levels/adjust`, { body, schema: StockView }),
      untrack: (storeId: string, variantId: string) => http.json('DELETE', `${inventory(storeId)}/variants/${e(variantId)}/levels`, { schema: StockView }),
    },
    content: {
      types: (storeId: string) => http.json('GET', `${content(storeId)}/types`, { schema: List(ContentType) }),
      type: (storeId: string, handle: string) => http.json('GET', type(storeId, handle), { schema: ContentType }),
      createType: (storeId: string, body: TypeBody & { readonly handle: string }) => http.json('POST', `${content(storeId)}/types`, { body, schema: ContentType }),
      updateType: (storeId: string, handle: string, body: TypeBody) => http.json('PUT', type(storeId, handle), { body, schema: ContentType }),
      deleteType: (storeId: string, handle: string) => http.empty('DELETE', type(storeId, handle)),
      form: (storeId: string, handle: string) => http.json('GET', `${type(storeId, handle)}/form`, { schema: FormDescription }),
      entries: (storeId: string, handle: string, query: PageQuery & { readonly status?: string }) =>
        http.json('GET', `${type(storeId, handle)}/entries`, { query: { status: query.status, page: query.page, pageSize: query.pageSize }, schema: EntryPage }),
      entry: (storeId: string, handle: string, entryId: string) => http.json('GET', `${type(storeId, handle)}/entries/${e(entryId)}`, { schema: Entry }),
      createEntry: (storeId: string, handle: string, body: EntryBody) => http.json('POST', `${type(storeId, handle)}/entries`, { body, schema: Entry }),
      updateEntry: (storeId: string, handle: string, entryId: string, body: EntryBody) => http.json('PUT', `${type(storeId, handle)}/entries/${e(entryId)}`, { body, schema: Entry }),
      deleteEntry: (storeId: string, handle: string, entryId: string) => http.empty('DELETE', `${type(storeId, handle)}/entries/${e(entryId)}`),
      submissions: (storeId: string, query: PageQuery) => http.json('GET', `${content(storeId)}/form-submissions`, { query: { page: query.page, pageSize: query.pageSize }, schema: SubmissionPage }),
      deleteSubmission: (storeId: string, submissionId: string) => http.empty('DELETE', `${content(storeId)}/form-submissions/${e(submissionId)}`),
    },
    orders: {
      list: (storeId: string, query: OrderQuery) =>
        http.json('GET', `${sales(storeId)}/orders`, {
          query: { status: query.status, fulfilmentStatus: query.fulfilmentStatus, paymentStatus: query.paymentStatus, phone: query.phone, number: query.number, overdue: query.overdue === undefined ? undefined : String(query.overdue), lateConfirm: query.lateConfirm === true ? 'true' : undefined, name: query.name, createdFrom: query.createdFrom, createdBefore: query.createdBefore, limit: query.limit, after: query.after },
          schema: OrderPage,
        }),
      toCollect: (storeId: string) => http.json('GET', `${sales(storeId)}/orders/to-collect`, { schema: CollectionList }),
      get: (storeId: string, orderId: string) => http.json('GET', order(storeId, orderId), { schema: OrderDetail }),
      history: (storeId: string, orderId: string) => http.json('GET', `${order(storeId, orderId)}/history`, { schema: List(HistoryEntry) }),
      payments: (storeId: string, orderId: string) => http.json('GET', `${order(storeId, orderId)}/payments`, { schema: PaymentLedger }),
      refund: (storeId: string, orderId: string, body: RefundBody) => http.json('POST', `${order(storeId, orderId)}/refunds`, { body, schema: RefundResult }),
      sheet: (storeId: string, orderId: string) => http.json('GET', `${order(storeId, orderId)}/sheet`, { schema: OrderSheet }),
      whatsapp: (storeId: string, orderId: string, kind: 'confirm' | 'update') => http.json('GET', `${order(storeId, orderId)}/whatsapp`, { query: { kind }, schema: WhatsappLink }),
      perform: (storeId: string, orderId: string, action: OrderAction, body: ActionBody) => http.json('POST', `${order(storeId, orderId)}/${ACTION_PATH[action]}`, { body, schema: OrderDetail }),
      settings: (storeId: string) => http.json('GET', `${sales(storeId)}/settings`, { schema: OrderSettings }),
      saveSettings: (storeId: string, body: OrderSettingsChange) => http.json('PUT', `${sales(storeId)}/settings`, { body, schema: OrderSettings }),
      blocked: (storeId: string) => http.json('GET', `${sales(storeId)}/blocklist`, { schema: List(BlockedPhone) }),
      block: (storeId: string, body: { readonly phone: string; readonly reason?: string }) => http.json('POST', `${sales(storeId)}/blocklist`, { body, schema: BlockedPhone }),
      unblock: (storeId: string, entryId: string) => http.empty('DELETE', `${sales(storeId)}/blocklist/${e(entryId)}`),
    },
    coupons: {
      list: (storeId: string, query: { readonly limit?: number; readonly cursor?: string }) => http.json('GET', `${store(storeId)}/coupons`, { query, schema: CouponPage }),
      create: (storeId: string, body: CouponBody) => http.json('POST', `${store(storeId)}/coupons`, { body, schema: Coupon }),
      update: (storeId: string, couponId: string, body: CouponBody) => http.json('PUT', `${store(storeId)}/coupons/${e(couponId)}`, { body, schema: Coupon }),
      remove: (storeId: string, couponId: string) => http.empty('DELETE', `${store(storeId)}/coupons/${e(couponId)}`),
    },
    zones: {
      list: (storeId: string, query: { readonly limit?: number; readonly cursor?: string }) => http.json('GET', `${store(storeId)}/delivery-zones`, { query, schema: ZonePage }),
      create: (storeId: string, body: ZoneBody) => http.json('POST', `${store(storeId)}/delivery-zones`, { body, schema: Zone }),
      update: (storeId: string, zoneId: string, body: ZoneBody) => http.json('PUT', `${store(storeId)}/delivery-zones/${e(zoneId)}`, { body, schema: Zone }),
      remove: (storeId: string, zoneId: string) => http.empty('DELETE', `${store(storeId)}/delivery-zones/${e(zoneId)}`),
    },
    checkout: {
      get: (storeId: string) => http.json('GET', `${store(storeId)}/checkout-settings`, { schema: CheckoutSettings }),
      save: (storeId: string, body: { readonly codFeeEnabled: boolean; readonly codFeeMinor: string }) => http.json('PUT', `${store(storeId)}/checkout-settings`, { body, schema: CheckoutSettings }),
    },
    media: {
      list: (storeId: string, query: { readonly limit?: number; readonly after?: string }) => http.json('GET', `${store(storeId)}/media`, { query, schema: MediaPage }),
      upload: (storeId: string, file: FileToUpload) => http.upload(`${store(storeId)}/media`, { ...file, schema: MediaItem }),
      remove: (storeId: string, mediaId: string) => http.empty('DELETE', `${store(storeId)}/media/${e(mediaId)}`),
    },
  };
}

export type Api = ReturnType<typeof createApi>;
