// The routes of the merchant panel's home and general settings (spec 13.4), composed: the store's profile (names,
// description, languages, logo, address) and the overview numbers. What each needs from the other modules is passed
// in here, so no module imports another: the logo's address comes from the media module, the clock from the platform.
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import type { UrlConfig } from '../kernel/http/urls.ts';
import { isMediaType, mediaUrl } from '../modules/media/index.ts';
import { createOverviewService } from '../modules/overview/index.ts';
import { overviewRoutes } from '../modules/overview/http/overview-routes.ts';
import { createPostgresOverview } from '../modules/overview/infra/postgres-overview.ts';
import { profileRoutes } from '../modules/stores/http/profile-routes.ts';
import type { StoresService } from '../modules/stores/index.ts';

export function composePanelHome(input: { readonly db: Database; readonly stores: StoresService; readonly urls: UrlConfig; readonly clock: Clock }): readonly RoutePlugin[] {
  const { db, stores, urls, clock } = input;
  return [
    profileRoutes({
      stores,
      urls,
      // A logo is a picture of the store's library: its type is one the media module keeps, or there is no address to give.
      logoUrl: (storeId, logo) => (isMediaType(logo.contentType) ? mediaUrl(urls, storeId, { id: logo.mediaId, contentType: logo.contentType }) : ''),
    }),
    overviewRoutes({ overview: createOverviewService({ repository: createPostgresOverview(db), clock }) }),
  ];
}
