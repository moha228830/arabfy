// The m22 catalog calls of the panel (spec 18.5): the add-ons of a product, the custom fields of a collection and their
// values on a product, and the stock history of a variant.
import './zod-setup.ts';
import { z } from 'zod';
import { AddonGroup, FieldDef, FieldValue, MovementPage, type AddonGroupBody, type FieldChoice } from './catalog-schemas.ts';
import type { Http } from './http.ts';

const e = encodeURIComponent;
const catalog = (storeId: string): string => `/v1/stores/${e(storeId)}/catalog`;

export interface FieldDefBody {
  readonly key: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly type: string;
  readonly choices?: readonly FieldChoice[];
  readonly filterable?: boolean;
}
export interface FieldDefChange {
  readonly nameAr?: string;
  readonly nameEn?: string;
  readonly choices?: readonly FieldChoice[];
  readonly filterable?: boolean;
}

export function createCatalogApi(http: Http) {
  return {
    addons: {
      get: async (storeId: string, productId: string) => (await http.json('GET', `${catalog(storeId)}/products/${e(productId)}/addons`, { schema: z.object({ groups: z.array(AddonGroup) }) })).groups,
      set: async (storeId: string, productId: string, groups: readonly AddonGroupBody[]) =>
        (await http.json('PUT', `${catalog(storeId)}/products/${e(productId)}/addons`, { body: { groups }, schema: z.object({ groups: z.array(AddonGroup) }) })).groups,
    },
    fields: {
      defs: async (storeId: string) => (await http.json('GET', `${catalog(storeId)}/fields`, { schema: z.object({ fields: z.array(FieldDef) }) })).fields,
      create: (storeId: string, collectionId: string, body: FieldDefBody) => http.json('POST', `${catalog(storeId)}/collections/${e(collectionId)}/fields`, { body, schema: FieldDef }),
      update: (storeId: string, defId: string, body: FieldDefChange) => http.json('PATCH', `${catalog(storeId)}/fields/${e(defId)}`, { body, schema: FieldDef }),
      remove: (storeId: string, defId: string) => http.empty('DELETE', `${catalog(storeId)}/fields/${e(defId)}`),
      values: async (storeId: string, productId: string) => (await http.json('GET', `${catalog(storeId)}/products/${e(productId)}/fields`, { schema: z.object({ values: z.array(FieldValue) }) })).values,
      setValues: async (storeId: string, productId: string, values: readonly { readonly defId: string; readonly value: string | number | boolean | null }[]) =>
        (await http.json('PUT', `${catalog(storeId)}/products/${e(productId)}/fields`, { body: { values }, schema: z.object({ values: z.array(FieldValue) }) })).values,
    },
    stockHistory: {
      list: (storeId: string, variantId: string, query: { readonly limit?: number; readonly after?: string } = {}) =>
        http.json('GET', `/v1/stores/${e(storeId)}/inventory/variants/${e(variantId)}/movements`, { query, schema: MovementPage }),
    },
  };
}
