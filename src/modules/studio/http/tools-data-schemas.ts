// The data tools' request bodies as schemas (zod), mirroring the wire types of
// domain/tools.ts. Strict, like the door's other bodies: a field nobody defined
// (`status`, `delete`, `sql`) is a refusal, so the tools can only be asked for what
// they do. The sizes here only bound the parse; the use cases judge the real limits.
import { z } from 'zod';
import { IMAGE_SHAPES, MAX_IMAGES_PER_CALL } from '../application/tools/index.ts';
import type {
  DefineContentTypeRequest,
  ProductImagesRequest,
  ReadUploadRequest,
  UpsertCollectionsRequest,
  UpsertEntriesRequest,
  UpsertPagesRequest,
  UpsertProductsRequest,
} from '../application/tools/index.ts';
import type { ParsedBody } from './tools-schemas.ts';

const ID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu);
const SHORT = z.string().max(500);
const TEXT = z.string().max(20_000);
const PAGE_BODY = z.string().max(60_000);
const MINOR = z.string().regex(/^[0-9]{1,18}$/u);

const optionSchema = z.strictObject({
  nameAr: SHORT,
  nameEn: SHORT,
  valuesAr: z.array(SHORT).max(100),
  valuesEn: z.array(SHORT).max(100),
});

const productSchema = z.strictObject({
  id: ID.optional(),
  titleAr: SHORT.optional(),
  titleEn: SHORT.optional(),
  descriptionAr: TEXT.optional(),
  descriptionEn: TEXT.optional(),
  handle: SHORT.optional(),
  options: z.array(optionSchema).max(3).optional(),
  priceMinor: MINOR.optional(),
  compareAtMinor: MINOR.optional(),
});

export const upsertProductsSchema = z.strictObject({ products: z.array(productSchema).min(1).max(25) });

const collectionSchema = z.strictObject({
  id: ID.optional(),
  titleAr: SHORT.optional(),
  titleEn: SHORT.optional(),
  descriptionAr: TEXT.optional(),
  descriptionEn: TEXT.optional(),
  handle: SHORT.optional(),
  productIds: z.array(ID).max(500).optional(),
});

export const upsertCollectionsSchema = z.strictObject({ collections: z.array(collectionSchema).min(1).max(25) });

const fieldSchema = z.strictObject({
  key: SHORT,
  type: SHORT,
  itemType: SHORT.optional(),
  refType: SHORT.optional(),
  labelAr: SHORT,
  labelEn: SHORT,
  required: z.boolean().optional(),
  hidden: z.boolean().optional(),
});

export const defineContentTypeSchema = z.strictObject({
  handle: SHORT,
  nameAr: SHORT,
  nameEn: SHORT,
  fields: z.array(fieldSchema).max(100),
});

const entrySchema = z.strictObject({
  id: ID.optional(),
  values: z.record(z.string().max(100), z.unknown()),
  position: z.number().int().optional(),
});

export const upsertEntriesSchema = z.strictObject({ type: SHORT, entries: z.array(entrySchema).min(1).max(50) });

const pageSchema = z.strictObject({
  handle: SHORT.min(1),
  titleAr: SHORT.optional(),
  titleEn: SHORT.optional(),
  bodyAr: PAGE_BODY.optional(),
  bodyEn: PAGE_BODY.optional(),
  template: SHORT.optional(),
});

export const upsertPagesSchema = z.strictObject({ pages: z.array(pageSchema).min(1).max(20) });

const productImageSchema = z.strictObject({
  productId: ID,
  prompt: z.string().trim().min(1).max(4096),
  shape: z.enum(IMAGE_SHAPES).optional(),
  altAr: SHORT.optional(),
  altEn: SHORT.optional(),
});

export const productImagesSchema = z.strictObject({ images: z.array(productImageSchema).min(1).max(MAX_IMAGES_PER_CALL) });

export const readUploadSchema = z.strictObject({ id: SHORT.optional() });

function refusal(error: z.ZodError): string {
  const where = error.issues.slice(0, 5).map((issue) => `${issue.path.length === 0 ? 'body' : issue.path.join('.')}: ${issue.code}`);
  return `The request body is not valid (${where.join('; ')}).`;
}

function parser<T>(schema: z.ZodType<T>, empty?: unknown): (body: unknown) => ParsedBody<T> {
  return (body) => {
    const parsed = schema.safeParse(body ?? empty);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: refusal(parsed.error) };
  };
}

export const parseUpsertProducts = parser<UpsertProductsRequest>(upsertProductsSchema);
export const parseUpsertCollections = parser<UpsertCollectionsRequest>(upsertCollectionsSchema);
export const parseDefineContentType = parser<DefineContentTypeRequest>(defineContentTypeSchema);
export const parseUpsertEntries = parser<UpsertEntriesRequest>(upsertEntriesSchema);
export const parseUpsertPages = parser<UpsertPagesRequest>(upsertPagesSchema);
export const parseProductImages = parser<ProductImagesRequest>(productImagesSchema);
export const parseReadUpload = parser<ReadUploadRequest>(readUploadSchema, {});
