// The shapes /v1 answers with, as the panel reads them (src/modules/*/ application and domain views, as
// the route plugins send them). Dates arrive as ISO text and stay text: the panel only shows them.
// Objects are not strict: a field the server adds later must not break a panel that does not use it.
import './zod-setup.ts';
import { z } from 'zod';

const DATE = z.string();
const STATUS = z.enum(['draft', 'active', 'archived']);

export const Account = z.object({ accountId: z.string(), email: z.string(), emailConfirmed: z.boolean(), isPlatformAdmin: z.boolean(), createdAt: DATE });
export type Account = z.infer<typeof Account>;

export const StoreSummary = z.object({
  id: z.string(),
  name: z.string(),
  subdomain: z.string(),
  status: z.string(),
  starred: z.boolean(),
  /** The owner paused the store: visitors read that it is closed for now. */
  paused: z.boolean(),
  currency: z.string(),
  locale: z.string(),
  role: z.string(),
  /** What the caller may do in the store (spec 3): the panel shows only the areas these reach. */
  scopes: z.array(z.string()),
  /** The store asks for two-step sign-in and this account has not set it up: nothing of it opens (spec 18.13). */
  mfaRequired: z.boolean().optional(),
  createdAt: DATE,
});
export type StoreSummary = z.infer<typeof StoreSummary>;

/** Whether the token in hand is a platform team entry, and until when (UI-9); the store it is inside comes with it. */
export const EntryState = z.object({ active: z.boolean(), storeId: z.string().optional(), startedAt: DATE.optional(), expiresAt: DATE.optional(), store: StoreSummary.optional() });
export type EntryState = z.infer<typeof EntryState>;

/** An option and its values. `valueIds` is one id per value as read; sent back, a null (or a missing list) is a new value. */
export const OptionDef = z.object({ nameAr: z.string(), nameEn: z.string(), valuesAr: z.array(z.string()), valuesEn: z.array(z.string()), valueIds: z.array(z.string().nullable()).optional() });
export type OptionDef = z.infer<typeof OptionDef>;

export const Variant = z.object({
  id: z.string(),
  position: z.number(),
  titleAr: z.string(),
  titleEn: z.string(),
  optionValuesAr: z.array(z.string()),
  optionValuesEn: z.array(z.string()),
  /** Switched off: not in the store and not sold, with its price and stock kept. */
  disabled: z.boolean().default(false),
  priceMinor: z.string(),
  compareAtMinor: z.string().nullable(),
  sku: z.string().nullable(),
  stock: z.number().nullable(),
  /** What the variant costs the merchant: the panel is the only place it is read. */
  costMinor: z.string().nullable().default(null),
  barcode: z.string().default(''),
  weightGrams: z.number().nullable().default(null),
  imageId: z.string().nullable().default(null),
});
export type Variant = z.infer<typeof Variant>;

export const ProductImage = z.object({
  id: z.string(),
  mediaId: z.string().nullable(),
  position: z.number(),
  src: z.string(),
  altAr: z.string(),
  altEn: z.string(),
  width: z.number(),
  height: z.number(),
});
export type ProductImage = z.infer<typeof ProductImage>;

export const Product = z.object({
  id: z.string(),
  handle: z.string(),
  status: STATUS,
  titleAr: z.string(),
  titleEn: z.string(),
  descriptionAr: z.string(),
  descriptionEn: z.string(),
  seoTitleAr: z.string(),
  seoTitleEn: z.string(),
  seoDescriptionAr: z.string(),
  seoDescriptionEn: z.string(),
  options: z.array(OptionDef),
  variants: z.array(Variant),
  images: z.array(ProductImage),
  currency: z.string(),
  version: z.number(),
  createdAt: DATE,
  updatedAt: DATE,
  brand: z.string().default(''),
  tags: z.array(z.string()).default([]),
  /** ISO times (UTC); null is no limit on that side. */
  publishAt: z.string().nullable().default(null),
  unpublishAt: z.string().nullable().default(null),
  preorder: z.boolean().default(false),
  preorderExpectedOn: z.string().nullable().default(null),
  soldByWeight: z.boolean().default(false),
  unitAr: z.string().default(''),
  unitEn: z.string().default(''),
  quantityStep: z.number().default(1),
  minQuantity: z.number().default(1),
  maxQuantity: z.number().nullable().default(null),
});
export type Product = z.infer<typeof Product>;

export const ProductSummary = z.object({ id: z.string(), handle: z.string(), status: STATUS, titleAr: z.string(), titleEn: z.string(), variantCount: z.number(), version: z.number(), createdAt: DATE });
export type ProductSummary = z.infer<typeof ProductSummary>;

/** A page of the product list, with the count of every product the filter matches and where the next page starts (null at the end). */
export const ProductPage = z.object({ items: z.array(ProductSummary), total: z.number(), limit: z.number(), next: z.string().nullable() });
export type ProductPage = z.infer<typeof ProductPage>;

/** What deleting a product did: it was removed, or kept archived because an order names it. */
export const DeleteOutcome = z.object({ outcome: z.enum(['deleted', 'archived']) });
export type DeleteOutcome = z.infer<typeof DeleteOutcome>;

export const SearchHit = z.object({ id: z.string(), handle: z.string(), status: STATUS, titleAr: z.string(), titleEn: z.string() });
export type SearchHit = z.infer<typeof SearchHit>;

export const Collection = z.object({
  id: z.string(),
  handle: z.string(),
  status: STATUS,
  titleAr: z.string(),
  titleEn: z.string(),
  descriptionAr: z.string(),
  descriptionEn: z.string(),
  productIds: z.array(z.string()),
  parentId: z.string().nullable().default(null),
  kind: z.enum(['manual', 'smart']).default('manual'),
  conditions: z.object({ match: z.enum(['all', 'any']), rules: z.array(z.record(z.string(), z.unknown())) }).nullable().default(null),
});
export type Collection = z.infer<typeof Collection>;

export const Location = z.object({ id: z.string(), name: z.string(), isDefault: z.boolean() });
export type Location = z.infer<typeof Location>;

export const StockView = z.object({
  variantId: z.string(),
  total: z.number().nullable(),
  levels: z.array(z.object({ locationId: z.string(), version: z.number(), available: z.number(), lowThreshold: z.number() })),
});
export type StockView = z.infer<typeof StockView>;

export const FIELD_TYPES = ['text', 'rich_text', 'number', 'money', 'boolean', 'date', 'image', 'url', 'product_ref', 'collection_ref', 'entry_ref', 'list'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
const FIELD_TYPE = z.enum(FIELD_TYPES);

/** What a list may hold: any field type but a list. */
export const ITEM_TYPES = ['text', 'rich_text', 'number', 'money', 'boolean', 'date', 'image', 'url', 'product_ref', 'collection_ref', 'entry_ref'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];
const ITEM_TYPE = z.enum(ITEM_TYPES);

export const FieldDef = z.object({
  key: z.string(),
  type: FIELD_TYPE,
  itemType: ITEM_TYPE.optional(),
  refType: z.string().optional(),
  labelAr: z.string(),
  labelEn: z.string(),
  required: z.boolean(),
  hidden: z.boolean(),
});
export type FieldDef = z.infer<typeof FieldDef>;

export const ContentType = z.object({ handle: z.string(), nameAr: z.string(), nameEn: z.string(), fields: z.array(FieldDef), entryCount: z.number(), createdAt: DATE });
export type ContentType = z.infer<typeof ContentType>;

const WIDGET = z.enum(['text', 'textarea', 'rich_text', 'number', 'money', 'checkbox', 'date', 'url', 'image', 'product_picker', 'collection_picker', 'entry_picker', 'list']);
export type Widget = z.infer<typeof WIDGET>;

const Validation = z.object({
  maxLength: z.number().optional(),
  pattern: z.string().optional(),
  schemes: z.array(z.string()).optional(),
  maxItems: z.number().optional(),
  refersTo: z.enum(['product', 'collection', 'entry']).optional(),
  refType: z.string().optional(),
  bilingual: z.boolean().optional(),
});
export type Validation = z.infer<typeof Validation>;

const Labels = z.object({ ar: z.string(), en: z.string() });

export const FormField = z.object({
  key: z.string(),
  type: FIELD_TYPE,
  widget: WIDGET,
  label: Labels,
  required: z.boolean(),
  validation: Validation,
  item: z.object({ type: ITEM_TYPE, widget: WIDGET, validation: Validation }).optional(),
});
export type FormField = z.infer<typeof FormField>;

/** What GET .../content/types/:handle/form sends: the panel draws the entry form from this and nothing else (spec 9.4). */
export const FormDescription = z.object({ handle: z.string(), name: Labels, fields: z.array(FormField) });
export type FormDescription = z.infer<typeof FormDescription>;

export const ENTRY_STATUSES = ['draft', 'active', 'archived'] as const;
export const Entry = z.object({
  id: z.string(),
  type: z.string(),
  status: z.enum(ENTRY_STATUSES),
  position: z.number(),
  values: z.record(z.string(), z.unknown()),
  createdAt: DATE,
  updatedAt: DATE,
});
export type Entry = z.infer<typeof Entry>;

const paged = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), page: z.number(), pageSize: z.number(), total: z.number() });
export const EntryPage = paged(Entry);
export type EntryPage = z.infer<typeof EntryPage>;

export const Submission = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  email: z.string(),
  phone: z.string(),
  message: z.string(),
  mailStatus: z.string(),
  createdAt: DATE,
});
export type Submission = z.infer<typeof Submission>;
export const SubmissionPage = paged(Submission);
export type SubmissionPage = z.infer<typeof SubmissionPage>;

export const MediaItem = z.object({
  id: z.string(),
  kind: z.string(),
  contentType: z.string(),
  byteSize: z.number(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  sha256: z.string(),
  url: z.string(),
  createdAt: DATE,
});
export type MediaItem = z.infer<typeof MediaItem>;
export const MediaPage = z.object({ items: z.array(MediaItem), next: z.string().optional() });
export type MediaPage = z.infer<typeof MediaPage>;
