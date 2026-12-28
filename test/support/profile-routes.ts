// The store profile route plugin with test doubles for its use cases, for the generated route tests (TEN-4, TEN-5, SEC-3, PLT-1,
// PLT-3). The doubles answer a fixed value and never touch a database: what the routes do with the real use cases is asked
// over HTTP in test/stores/store-settings.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { profileRoutes, type ProfileRoutesDeps } from '../../src/modules/stores/http/profile-routes.ts';
import type { StoreProfile } from '../../src/modules/stores/application/store-settings.ts';

const PROFILE: StoreProfile = { nameAr: '', nameEn: 'double', descriptionAr: '', descriptionEn: '', currency: 'SAR', locales: ['ar'], primaryLocale: 'ar', subdomain: 'double-shop', status: 'active', logo: null };

const PROFILE_DOUBLE: ProfileRoutesDeps['stores'] = {
  getProfile: () => Promise.resolve(PROFILE),
  saveProfile: () => Promise.resolve(),
};

export const PROFILE_ROUTE_PLUGINS: readonly RoutePlugin[] = [
  profileRoutes({ stores: PROFILE_DOUBLE, urls: { scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' }, logoUrl: () => 'https://stores.test/logo' }),
];
