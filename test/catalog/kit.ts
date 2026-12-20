// Shared set-up for the catalog tests: a real database, a fixed clock, the stores
// module to make stores (each born with its default location), and the catalog
// service on Postgres. A test makes a shop, acts as its owner, and reads the
// tables as a superuser to check what the use cases really did.
import { randomUUID } from 'node:crypto';
import { OWNER_SCOPES, type Actor, type Scope } from '../../src/kernel/actor.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { createCatalogService, type CatalogService, type MediaImages, type ProductView } from '../../src/modules/catalog/index.ts';
import { createPostgresCatalog } from '../../src/modules/catalog/infra/postgres-catalog.ts';
import { mediaUrl, type MediaObject, type MediaRepository } from '../../src/modules/media/index.ts';
import { createPostgresMedia } from '../../src/modules/media/infra/postgres-media.ts';
import { createRig, makeStore, ownerActor, type Rig } from '../stores/kit.ts';

export const MEDIA_URLS: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' };

/** What main.ts fills for the catalog: a store's picture, read through the media module's own repository. */
export function mediaImagesOf(media: MediaRepository, urls: UrlConfig): MediaImages {
  return {
    async lookup(storeId, mediaId) {
      const found = await media.find(storeId, mediaId);
      if (found === undefined) return { kind: 'none' };
      if (found.kind !== 'image' || found.width === undefined || found.height === undefined) return { kind: 'other' };
      return { kind: 'image', id: found.id, src: mediaUrl(urls, storeId, found), width: found.width, height: found.height };
    },
  };
}

export interface CatalogRig {
  readonly stores: Rig;
  readonly catalog: CatalogService;
  readonly media: MediaRepository;
}

export async function createCatalogRig(): Promise<CatalogRig> {
  const stores = await createRig();
  const media = createPostgresMedia(stores.td.db);
  const catalog = createCatalogService({
    repository: createPostgresCatalog(stores.td.db, stores.clock),
    media: mediaImagesOf(media, MEDIA_URLS),
    clock: stores.clock,
  });
  return { stores, catalog, media };
}

/** A stored picture of the shop (the bytes are not needed: the catalog reads only the row). */
export async function addPicture(rig: CatalogRig, storeId: string, kind: 'image' | 'font' = 'image'): Promise<MediaObject> {
  const sha256 = randomUUID().replaceAll('-', '').repeat(2);
  const object: MediaObject = {
    id: randomUUID(),
    kind,
    contentType: kind === 'image' ? 'image/png' : 'font/woff2',
    byteSize: 10,
    width: kind === 'image' ? 640 : undefined,
    height: kind === 'image' ? 480 : undefined,
    sha256,
    storageKey: `${storeId}/${sha256}`,
    createdAt: rig.stores.clock.now(),
  };
  return (await rig.media.insert(storeId, object)).object;
}

export interface Shop {
  readonly storeId: string;
  readonly owner: Actor;
}

export async function makeShop(rig: CatalogRig): Promise<Shop> {
  const { owner, store } = await makeStore(rig.stores);
  // The store's profile is made with the store (migration 0014); this only guarantees one for a store a test made by other means.
  await rig.stores.td.admin.query(`INSERT INTO store_profile (store_id, name_en, currency) VALUES ($1, 'Shop', $2) ON CONFLICT (store_id) DO NOTHING`, [store.id, store.currency]);
  return { storeId: store.id, owner: ownerActor(owner, store.id) };
}

/** An actor in the shop holding exactly these scopes. */
export function actorWith(shop: Shop, scopes: readonly Scope[]): Actor {
  return { kind: 'staff', id: shop.owner.id, storeId: shop.storeId, scopes: new Set(scopes) };
}

export { OWNER_SCOPES };

export const MONEY = { minor: '14999' } as const;

/** A draft product with the given option lists and its variants generated at one price. */
export async function productWithVariants(
  rig: CatalogRig,
  shop: Shop,
  options: readonly { nameEn: string; nameAr?: string; valuesEn: readonly string[]; valuesAr?: readonly string[] }[],
  handle?: string,
): Promise<ProductView> {
  const created = await rig.catalog.createProduct(shop.owner, {
    titleAr: 'قميص',
    titleEn: 'Shirt',
    ...(handle === undefined ? {} : { handle }),
  });
  await rig.catalog.setOptions(shop.owner, created.id, options.map((o) => ({
    nameAr: o.nameAr ?? o.nameEn,
    nameEn: o.nameEn,
    valuesAr: o.valuesAr ?? o.valuesEn,
    valuesEn: o.valuesEn,
  })));
  return rig.catalog.generateVariants(shop.owner, created.id, { priceMinor: '14999' });
}

export async function defaultLocationId(rig: CatalogRig, shop: Shop): Promise<string> {
  const r = await rig.stores.td.admin.query<{ id: string }>('SELECT id FROM locations WHERE store_id = $1 AND is_default', [shop.storeId]);
  const id = r.rows[0]?.id;
  if (id === undefined) throw new Error('the store has no default location');
  return id;
}

export async function levelOf(rig: CatalogRig, variantId: string, locationId?: string): Promise<number | undefined> {
  const r = await rig.stores.td.admin.query<{ available: number }>(
    `SELECT available FROM inventory_levels WHERE variant_id = $1 ${locationId === undefined ? '' : 'AND location_id = $2'}`,
    locationId === undefined ? [variantId] : [variantId, locationId],
  );
  return r.rows[0]?.available;
}

/**
 * Rows as the storefront reads them: through the pub_* views, as the render role, inside the store's
 * transaction. (A superuser sees nothing there: the views are owned by the migrator, under row level security.)
 */
export async function viewRows<T extends Record<string, unknown>>(rig: CatalogRig, storeId: string, text: string, params: readonly unknown[] = []): Promise<T[]> {
  const client = await rig.stores.td.rawPool('arabfy_render').connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.store_id', $1, true)", [storeId]);
    const result = await client.query<T>(text, [...params]);
    await client.query('COMMIT');
    return result.rows;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
