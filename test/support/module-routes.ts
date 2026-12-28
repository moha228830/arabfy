// The route plugins of the real modules, as the generated tests see them (TEN-4,
// TEN-5, SEC-3, PLT-1, PLT-3, IDN-2). When a module gains routes, add its plugin
// here with test doubles for its use cases: every generated test then covers the
// new routes without being touched. A route that exists in the application and
// not in this list is a route no generated test asks. The doubles answer a fixed
// value and never touch a database: what the routes do with the real use cases is
// asked over HTTP in test/platform/panel-*.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { identityRoutes, type AccountApi } from '../../src/modules/identity/http/account-routes.ts';
import { catalogRoutes, type CatalogApi } from '../../src/modules/catalog/http/catalog-routes.ts';
import type { FieldDef } from '../../src/modules/catalog/domain/fields.ts';
import { mediaRoutes, type MediaApi } from '../../src/modules/media/http/media-routes.ts';
import { storeRoutes, type StoreApi } from '../../src/modules/stores/http/store-routes.ts';
import { CHECKOUT_ROUTE_PLUGINS } from './checkout-routes.ts';
import { ORDERS_ROUTE_PLUGINS } from './orders-routes.ts';
import { CUSTOMERS_ROUTE_PLUGINS } from './customers-routes.ts';
import { TAX_ROUTE_PLUGINS } from './tax-routes.ts';
import { REPORTS_ROUTE_PLUGINS } from './reports-routes.ts';
import { DEVELOPERS_ROUTE_PLUGINS } from './developers-routes.ts';
import { PAYMENTS_ROUTE_PLUGINS } from './payments-routes.ts';
import { APPS_ROUTE_PLUGINS } from './apps-routes.ts';
import { NOTIFICATIONS_ROUTE_PLUGINS } from './notifications-routes.ts';
import { COMPAT_ROUTE_PLUGINS } from './compat-routes.ts';
import { M7_ROUTE_PLUGINS } from './m7-routes.ts';
import { M9_ROUTE_PLUGINS } from './m9-routes.ts';
import { THEME_EDITOR_ROUTE_PLUGINS } from './theme-editor-routes.ts';
import { TRAFFIC_ROUTE_PLUGINS } from './traffic-routes.ts';
import { CONTENT_ROUTE_PLUGINS } from './content-routes.ts';
import { MARKETING_ROUTE_PLUGINS } from './marketing-routes.ts';
import { PIXELS_ROUTE_PLUGINS } from './pixels-routes.ts';
import { EINVOICE_ROUTE_PLUGINS } from './einvoice-routes.ts';
import { GIFTCARDS_ROUTE_PLUGINS } from './giftcards-routes.ts';
import { LOYALTY_ROUTE_PLUGINS } from './loyalty-routes.ts';
import { AFFILIATES_ROUTE_PLUGINS } from './affiliates-routes.ts';
import { OVERVIEW_ROUTE_PLUGINS } from './overview-routes.ts';
import { PROFILE_ROUTE_PLUGINS } from './profile-routes.ts';
import type { CollectionView, ProductView } from '../../src/modules/catalog/index.ts';
import type { Member, StoreSummary } from '../../src/modules/stores/domain/store.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const SUMMARY: StoreSummary = {
  id: ID,
  name: 'double',
  subdomain: 'double-shop',
  status: 'active',
  starred: false,
  paused: false,
  currency: 'SAR',
  locale: 'ar',
  role: 'owner',
  scopes: [],
  createdAt: WHEN,
};
const MEMBER: Member = { accountId: ID, role: 'staff', groups: [], roleIds: [], createdAt: WHEN };

const IDENTITY_DOUBLE: AccountApi = {
  mfaStatus: () => Promise.resolve({ enabled: false, recoveryCodesLeft: 0 }),
  startMfa: () => Promise.resolve({ secret: 'A', otpauthUri: 'otpauth://totp/x', qrSvg: '<svg/>' }),
  confirmMfa: () => Promise.resolve({ recoveryCodes: [] }),
  disableMfa: () => Promise.resolve(),
  me: () => Promise.resolve({ accountId: ID, email: 'double@example.com', emailConfirmed: false, isPlatformAdmin: false, createdAt: WHEN }),
  logout: () => Promise.resolve(),
  changePassword: () => Promise.resolve(),
  regenerateRecoveryCodes: () => Promise.resolve({ recoveryCodes: [] }),
  emailConfirmationStatus: () => Promise.resolve({ email: 'double@example.com', confirmed: false, pending: false }),
  requestEmailConfirmation: () => Promise.resolve(),
  confirmEmail: () => Promise.resolve(),
};

const STORES_DOUBLE: StoreApi = {
  listMyStores: () => Promise.resolve([SUMMARY]),
  createStore: () => Promise.resolve(SUMMARY),
  renameStore: () => Promise.resolve(SUMMARY),
  starStore: () => Promise.resolve(SUMMARY),
  changeSubdomain: () => Promise.resolve(SUMMARY),
  pauseStore: () => Promise.resolve(SUMMARY),
  resumeStore: () => Promise.resolve(SUMMARY),
  closeStore: () => Promise.resolve(SUMMARY),
  reopenStore: () => Promise.resolve(SUMMARY),
  listMembers: () => Promise.resolve([MEMBER]),
  inviteStaff: () => Promise.resolve(MEMBER),
  changeGroups: () => Promise.resolve(MEMBER),
  removeMember: () => Promise.resolve(),
};

const PRODUCT: ProductView = {
  id: ID,
  handle: 'double',
  status: 'draft',
  titleAr: '',
  titleEn: 'double',
  descriptionAr: '',
  descriptionEn: '',
  seoTitleAr: '',
  seoTitleEn: '',
  seoDescriptionAr: '',
  seoDescriptionEn: '',
  options: [],
  variants: [],
  images: [],
  currency: 'SAR',
  brand: '',
  tags: [],
  publishAt: null,
  unpublishAt: null,
  preorder: false,
  preorderExpectedOn: null,
  soldByWeight: false,
  unitAr: '',
  unitEn: '',
  quantityStep: 1,
  minQuantity: 1,
  maxQuantity: null,
  version: 1,
  createdAt: WHEN,
  updatedAt: WHEN,
};
const COLLECTION: CollectionView = { id: ID, handle: 'double', status: 'draft', titleAr: '', titleEn: 'double', descriptionAr: '', descriptionEn: '', productIds: [], parentId: null, kind: 'manual', conditions: null };
// Every field of an edit is optional, so an empty body reaches the handler: the double answers it like the others.
const FIELD_DEF: FieldDef = { id: ID, collectionId: ID, key: 'double', position: 0, nameAr: '', nameEn: 'double', type: 'text', choices: [], filterable: false };

const CATALOG_DOUBLE: CatalogApi = {
  createProduct: () => Promise.resolve(PRODUCT),
  updateProduct: () => Promise.resolve(PRODUCT),
  publishProduct: () => Promise.resolve(PRODUCT),
  archiveProduct: () => Promise.resolve(PRODUCT),
  deleteProduct: () => Promise.resolve({ outcome: 'deleted' }),
  duplicateProduct: () => Promise.resolve(PRODUCT),
  changeHandle: () => Promise.resolve(PRODUCT),
  getProduct: () => Promise.resolve(PRODUCT),
  listProducts: () => Promise.resolve({ items: [], total: 0, limit: 50, next: null }),
  findByHandle: () => Promise.resolve({ kind: 'none' }),
  setOptions: () => Promise.resolve(PRODUCT),
  generateVariants: () => Promise.resolve(PRODUCT),
  updateVariant: () => Promise.resolve(PRODUCT),
  attachImage: () => Promise.resolve(PRODUCT),
  updateImage: () => Promise.resolve(PRODUCT),
  reorderImages: () => Promise.resolve(PRODUCT),
  detachImage: () => Promise.resolve(PRODUCT),
  createCollection: () => Promise.resolve(COLLECTION),
  updateCollection: () => Promise.resolve(COLLECTION),
  setCollectionProducts: () => Promise.resolve(COLLECTION),
  listCollections: () => Promise.resolve([]),
  search: () => Promise.resolve([]),
  getAddons: () => Promise.resolve([]),
  setAddons: () => Promise.resolve([]),
  listFieldDefs: () => Promise.resolve([]),
  createFieldDef: () => Promise.resolve(FIELD_DEF),
  updateFieldDef: () => Promise.resolve(FIELD_DEF),
  deleteFieldDef: () => Promise.resolve(),
  getFieldValues: () => Promise.resolve([]),
  setFieldValues: () => Promise.resolve([]),
  listStockMovements: () => Promise.resolve({ items: [], limit: 50, next: null }),
  listLocations: () => Promise.resolve([]),
  getStock: () => Promise.resolve({ variantId: ID, total: null, levels: [] }),
  setStock: () => Promise.resolve({ variantId: ID, total: null, levels: [] }),
  adjustStock: () => Promise.resolve({ variantId: ID, total: null, levels: [] }),
  untrackStock: () => Promise.resolve({ variantId: ID, total: null, levels: [] }),
  reserveStock: () => Promise.resolve([]),
  releaseStock: () => Promise.resolve([]),
  bulkUpdate: () => Promise.resolve({ updated: [], skipped: [] }),
  importProducts: () => Promise.resolve({ applied: false, products: 0, variants: 0, errors: [], errorCount: 0, skipped: [], skippedCount: 0 }),
};

const MEDIA_OBJECT = {
  id: ID,
  kind: 'image',
  contentType: 'image/png',
  byteSize: 1,
  width: 1,
  height: 1,
  sha256: '0'.repeat(64),
  storageKey: `${ID}/${'0'.repeat(64)}`,
  createdAt: WHEN,
} as const;

const MEDIA_DOUBLE: MediaApi = {
  upload: () => Promise.resolve({ media: MEDIA_OBJECT, created: true }),
  list: () => Promise.resolve({ items: [MEDIA_OBJECT], next: undefined }),
  remove: () => Promise.resolve(),
};

export const MODULE_ROUTE_PLUGINS: readonly RoutePlugin[] = [
  identityRoutes({ identity: IDENTITY_DOUBLE }),
  storeRoutes({ stores: STORES_DOUBLE }),
  catalogRoutes({ catalog: CATALOG_DOUBLE }),
  mediaRoutes({ media: MEDIA_DOUBLE, urls: { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' } }),
  ...CONTENT_ROUTE_PLUGINS,
  ...CHECKOUT_ROUTE_PLUGINS,
  ...ORDERS_ROUTE_PLUGINS,
  ...CUSTOMERS_ROUTE_PLUGINS,
  ...TAX_ROUTE_PLUGINS,
  ...REPORTS_ROUTE_PLUGINS,
  ...DEVELOPERS_ROUTE_PLUGINS,
  ...PAYMENTS_ROUTE_PLUGINS,
  ...APPS_ROUTE_PLUGINS,
  ...NOTIFICATIONS_ROUTE_PLUGINS,
  ...COMPAT_ROUTE_PLUGINS,
  ...M7_ROUTE_PLUGINS,
  ...M9_ROUTE_PLUGINS,
  ...THEME_EDITOR_ROUTE_PLUGINS,
  ...TRAFFIC_ROUTE_PLUGINS,
  ...MARKETING_ROUTE_PLUGINS,
  ...PIXELS_ROUTE_PLUGINS,
  ...EINVOICE_ROUTE_PLUGINS,
  ...GIFTCARDS_ROUTE_PLUGINS,
  ...LOYALTY_ROUTE_PLUGINS,
  ...AFFILIATES_ROUTE_PLUGINS,
  ...OVERVIEW_ROUTE_PLUGINS,
  ...PROFILE_ROUTE_PLUGINS,
];
