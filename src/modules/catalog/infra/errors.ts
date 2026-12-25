// What the database says when one of its rules refuses, turned into the module's
// own errors. The rules are the database's (migration 0011); this only gives
// each refusal the code the page and the tests know.
import { AppError } from '../../../kernel/errors.ts';

interface PgFailure {
  readonly code: string | undefined;
  readonly constraint: string | undefined;
  readonly message: string;
}

function pgFailure(error: unknown): PgFailure | undefined {
  if (typeof error !== 'object' || error === null || !('message' in error) || typeof error.message !== 'string') return undefined;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  const constraint = 'constraint' in error && typeof error.constraint === 'string' ? error.constraint : undefined;
  return { code, constraint, message: error.message };
}

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

const UNIQUE: Readonly<Record<string, readonly [AppError['kind'], string]>> = {
  catalog_products_handle_key: ['conflict', 'catalog.handle_taken'],
  catalog_collections_handle_key: ['conflict', 'catalog.handle_taken'],
  catalog_variants_sku_key: ['conflict', 'catalog.sku_taken'],
  inventory_movements_order_key: ['conflict', 'catalog.already_reserved'],
  catalog_product_images_media_key: ['conflict', 'catalog.image_already_attached'],
  catalog_field_defs_key_key: ['conflict', 'catalog.field_key_taken'],
};

// `catalog.<code>: <detail>` raised by the stock functions and the variant trigger.
const RAISED: readonly (readonly [string, AppError['kind'], string])[] = [
  ['catalog.out_of_stock', 'conflict', 'catalog.out_of_stock'],
  ['catalog.variant_not_found', 'not_found', 'catalog.variant_not_found'],
  ['catalog.location_not_found', 'not_found', 'catalog.location_not_found'],
  ['catalog.stock_invalid', 'invalid', 'catalog.stock_invalid'],
  ['catalog.stock_stale', 'conflict', 'catalog.stock_stale'],
  ['catalog.variant_cap', 'invalid', 'catalog.variant_cap'],
  ['catalog.collection_cycle', 'invalid', 'catalog.collection_cycle'],
  ['catalog.collection_too_deep', 'invalid', 'catalog.collection_too_deep'],
  ['catalog.collection_parent_unknown', 'not_found', 'catalog.collection_not_found'],
];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u;

/** The module's error for a refusal by the database, or the error itself when it is not one. */
export function translate(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const failure = pgFailure(error);
  if (failure === undefined) return error;
  const { code, constraint, message } = failure;
  if (code === UNIQUE_VIOLATION && constraint !== undefined) {
    const known = UNIQUE[constraint];
    if (known !== undefined) return new AppError(known[0], known[1], { cause: error });
  }
  // The file was taken out of the library between the lookup and the insert.
  if (code === FOREIGN_KEY_VIOLATION && constraint === 'catalog_product_images_media_fkey') return new AppError('not_found', 'catalog.media_not_found', { cause: error });
  // The plan's product limit (migration 0025): `plans.limit_products: 500`. The product is refused and nothing is deleted.
  const limit = /^plans\.limit_products: (\d+)/u.exec(message);
  if (limit !== null) return new AppError('limit', 'plan.products_limit', { cause: error, details: { limit: Number(limit[1]) } });
  for (const [prefix, kind, appCode] of RAISED) {
    if (!message.startsWith(`${prefix}:`)) continue;
    // The id after the colon is the variant (or location) the refusal is about: the caller may show it.
    const id = UUID.exec(message)?.[0];
    return new AppError(kind, appCode, { cause: error, ...(id === undefined ? {} : { details: { [appCode.includes('location') ? 'locationId' : 'variantId']: id } }) });
  }
  return error;
}
