// The m22 catalog routes of the panel (spec 18.5): add-ons, custom fields, and the stock history of a variant. Every one is a
// `store` route like its neighbours: reading takes `read_products` (the history, `read_inventory`) and writing `write_products`.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { CatalogService } from '../application/service.ts';

export type ExtrasApi = Pick<
  CatalogService,
  'getAddons' | 'setAddons' | 'listFieldDefs' | 'createFieldDef' | 'updateFieldDef' | 'deleteFieldDef' | 'getFieldValues' | 'setFieldValues' | 'listStockMovements'
>;

const TEXT = z.string().max(200);
const ID = z.string().max(64);
const OPTION = z.strictObject({ id: ID.nullable().optional(), nameAr: TEXT, nameEn: TEXT, priceDeltaMinor: z.string().max(20) });
const GROUP = z.strictObject({ id: ID.nullable().optional(), nameAr: TEXT, nameEn: TEXT, minChoices: z.number(), maxChoices: z.number(), options: z.array(OPTION).max(60) });
const ADDONS = z.strictObject({ groups: z.array(GROUP).max(12) });
const CHOICE = z.strictObject({ value: TEXT, ar: TEXT, en: TEXT });
const DEF = z.strictObject({ key: z.string().max(60), nameAr: TEXT, nameEn: TEXT, type: z.string().max(20), choices: z.array(CHOICE).max(60).optional(), filterable: z.boolean().optional() });
const DEF_UPDATE = z.strictObject({ nameAr: TEXT.optional(), nameEn: TEXT.optional(), choices: z.array(CHOICE).max(60).optional(), filterable: z.boolean().optional() });
const VALUES = z.strictObject({ values: z.array(z.strictObject({ defId: ID, value: z.union([z.string().max(300), z.number(), z.boolean(), z.null()]) })).max(80) });
const HISTORY = z.object({ limit: z.coerce.number().int().optional(), after: z.string().max(200).optional() });
const PRODUCT_PARAMS = z.object({ productId: ID });
const COLLECTION_PARAMS = z.object({ collectionId: ID });
const DEF_PARAMS = z.object({ defId: ID });
const VARIANT_PARAMS = z.object({ variantId: ID });
const LIST_DEFS = z.object({ collectionId: ID.optional() });

const READ = { kind: 'store', scope: 'read_products', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_products', storeParam: 'storeId' } as const;
const READ_STOCK = { kind: 'store', scope: 'read_inventory', storeParam: 'storeId' } as const;
const BASE = '/v1/stores/:storeId/catalog';

export function extrasRoutes({ catalog }: { readonly catalog: ExtrasApi }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${BASE}/products/:productId/addons`, READ, async ({ actor, request }) => ({ groups: await catalog.getAddons(actor, parseInput(PRODUCT_PARAMS, request.params).productId) }));
    routes.put(`${BASE}/products/:productId/addons`, WRITE, async ({ actor, request }) => ({
      groups: await catalog.setAddons(actor, parseInput(PRODUCT_PARAMS, request.params).productId, parseInput(ADDONS, request.body).groups),
    }));

    routes.get(`${BASE}/fields`, READ, async ({ actor, request }) => ({ fields: await catalog.listFieldDefs(actor, parseInput(LIST_DEFS, request.query).collectionId) }));
    routes.post(`${BASE}/collections/:collectionId/fields`, WRITE, async ({ actor, request, reply }) => {
      const made = await catalog.createFieldDef(actor, parseInput(COLLECTION_PARAMS, request.params).collectionId, parseInput(DEF, request.body));
      return reply.code(201).send(made);
    });
    routes.patch(`${BASE}/fields/:defId`, WRITE, ({ actor, request }) => catalog.updateFieldDef(actor, parseInput(DEF_PARAMS, request.params).defId, parseInput(DEF_UPDATE, request.body)));
    routes.delete(`${BASE}/fields/:defId`, WRITE, async ({ actor, request, reply }) => {
      await catalog.deleteFieldDef(actor, parseInput(DEF_PARAMS, request.params).defId);
      return reply.code(204).send();
    });
    routes.get(`${BASE}/products/:productId/fields`, READ, async ({ actor, request }) => ({ values: await catalog.getFieldValues(actor, parseInput(PRODUCT_PARAMS, request.params).productId) }));
    routes.put(`${BASE}/products/:productId/fields`, WRITE, async ({ actor, request }) => ({
      values: await catalog.setFieldValues(actor, parseInput(PRODUCT_PARAMS, request.params).productId, parseInput(VALUES, request.body).values),
    }));

    routes.get(`/v1/stores/:storeId/inventory/variants/:variantId/movements`, READ_STOCK, ({ actor, request }) =>
      catalog.listStockMovements(actor, parseInput(VARIANT_PARAMS, request.params).variantId, parseInput(HISTORY, request.query)),
    );
  };
}
