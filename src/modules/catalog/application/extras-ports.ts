// What the m22 catalog (spec 18.5) asks of storage, beside the older CatalogTransaction (whose size is held by the port gate):
// add-ons, custom fields, the stock history and the checks that tie them to a product. The Postgres implementation is in infra/.
// Every method runs inside the one transaction `inStore` opened for one store.
import type { AddonGroup, AddonGroupWrite } from '../domain/addons.ts';
import type { Cursor } from '../domain/cursor.ts';
import type { FieldDef, FieldType, FieldValue, FieldChoice, StoredValue } from '../domain/fields.ts';

export interface AddonStore {
  /** The product's groups with their options, in the order shown. */
  addonGroups(productId: string): Promise<readonly AddonGroup[]>;
  /** Makes the product's groups exactly these: kept ids are updated, new ones inserted, the rest deleted. */
  replaceAddons(productId: string, groups: readonly AddonGroupWrite[]): Promise<void>;
}

export interface NewFieldDef {
  readonly id: string;
  readonly collectionId: string;
  readonly key: string;
  readonly position: number;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly type: FieldType;
  readonly choices: readonly FieldChoice[];
  readonly filterable: boolean;
}

export interface FieldDefPatch {
  readonly nameAr?: string;
  readonly nameEn?: string;
  readonly choices?: readonly FieldChoice[];
  readonly filterable?: boolean;
  readonly position?: number;
}

export interface FieldStore {
  /** The definitions of one collection, or of every collection of the store, in the order shown. */
  fieldDefs(collectionId: string | undefined): Promise<readonly FieldDef[]>;
  fieldDef(id: string): Promise<FieldDef | undefined>;
  insertFieldDef(def: NewFieldDef): Promise<void>;
  updateFieldDef(id: string, patch: FieldDefPatch): Promise<void>;
  /** Deletes the definition with every product's value of it. */
  deleteFieldDef(id: string): Promise<void>;
  /** The values a product holds, with the key and type of each definition. */
  fieldValues(productId: string): Promise<readonly FieldValue[]>;
  /** Writes the value, or clears it when `stored` is null. */
  setFieldValue(productId: string, def: { readonly id: string; readonly type: FieldType }, stored: StoredValue | null): Promise<void>;
}

/** One line of a variant's stock history: a row of inventory_movements with the order it belongs to. */
export interface StockMovement {
  readonly id: string;
  readonly at: Date;
  /** What moved the stock: set, reserve, release, untrack, adjust, restock, reserve_late or release_late. */
  readonly reason: string;
  readonly delta: number;
  readonly availableAfter: number;
  readonly locationId: string;
  readonly orderId: string | null;
  readonly orderNumber: number | null;
  readonly refundId: string | null;
  readonly actorKind: string;
  readonly actorId: string;
}

export interface HistoryStore {
  /** One page of the variant's movements, newest first, and where the page after it starts (null at the end). */
  stockMovements(variantId: string, limit: number, after: Cursor | undefined): Promise<{ readonly items: readonly StockMovement[]; readonly next: Cursor | null }>;
}

export interface ImageStore {
  /** Whether the picture is one of this product's. */
  productHasImage(productId: string, imageId: string): Promise<boolean>;
}

export type ExtrasTransaction = AddonStore & FieldStore & HistoryStore & ImageStore;
