// The general settings of a store (spec 13.4): `GET` and `PUT /v1/stores/:storeId/profile`. The settings group
// holds both rights; the owner holds them all. The answer carries the addresses the screen needs, built here from
// the one URL config: the store's own address and the logo's picture.
import { z } from 'zod';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import { storeOrigin } from '../../../kernel/http/urls.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { StoresService } from '../application/service.ts';
import { STORE_LOCALES, type StoreProfile } from '../application/store-settings.ts';

export interface ProfileRoutesDeps {
  readonly stores: Pick<StoresService, 'getProfile' | 'saveProfile'>;
  readonly urls: UrlConfig;
  /** Where a picture of a store is served: the media module's own path rule (`mediaUrl`), handed in by the composition root. */
  readonly logoUrl: (storeId: string, logo: { readonly mediaId: string; readonly contentType: string }) => string;
}

const TEXT = z.string().max(2000);
const SAVE = z.strictObject({
  nameAr: TEXT,
  nameEn: TEXT,
  descriptionAr: TEXT,
  descriptionEn: TEXT,
  locales: z.array(z.enum(STORE_LOCALES)).max(2),
  primaryLocale: z.enum(STORE_LOCALES),
  logoMediaId: z.string().max(64).nullable(),
});

function view(deps: ProfileRoutesDeps, storeId: string, profile: StoreProfile): Record<string, unknown> {
  return {
    nameAr: profile.nameAr,
    nameEn: profile.nameEn,
    descriptionAr: profile.descriptionAr,
    descriptionEn: profile.descriptionEn,
    currency: profile.currency,
    // The currency is not editable: the screen says why.
    currencyLocked: true,
    locales: profile.locales,
    primaryLocale: profile.primaryLocale,
    subdomain: profile.subdomain,
    status: profile.status,
    address: storeOrigin(deps.urls, profile.subdomain),
    logo: profile.logo === null ? null : { mediaId: profile.logo.mediaId, url: deps.logoUrl(storeId, profile.logo) },
  };
}

export function profileRoutes(deps: ProfileRoutesDeps): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get('/v1/stores/:storeId/profile', { kind: 'store', scope: 'read_settings', storeParam: 'storeId' }, async ({ actor }) => view(deps, actor.storeId, await deps.stores.getProfile(actor)));
    routes.put('/v1/stores/:storeId/profile', { kind: 'store', scope: 'write_settings', storeParam: 'storeId' }, async ({ actor, request }) => {
      await deps.stores.saveProfile(actor, parseInput(SAVE, request.body));
      return view(deps, actor.storeId, await deps.stores.getProfile(actor));
    });
  };
}
