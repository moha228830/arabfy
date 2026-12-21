// The catalog's route plugin: the product routes and the stock routes, from one
// service. main.ts registers this one plugin.
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { bulkRoutes, type BulkApi } from './bulk-routes.ts';
import { productRoutes, type ProductApi } from './product-routes.ts';
import { stockRoutes, type StockApi } from './stock-routes.ts';

export type CatalogApi = ProductApi & StockApi & BulkApi;

export interface CatalogRoutesDeps {
  readonly catalog: CatalogApi;
}

export function catalogRoutes({ catalog }: CatalogRoutesDeps): RoutePlugin {
  const products = productRoutes({ catalog });
  const stock = stockRoutes({ catalog });
  const bulk = bulkRoutes({ catalog });
  return async (routes) => {
    await products(routes);
    await stock(routes);
    await bulk(routes);
  };
}
