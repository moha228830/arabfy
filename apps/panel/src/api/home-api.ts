// The panel's calls for the home numbers and the general settings of the store.
import './zod-setup.ts';
import type { Http } from './http.ts';
import { Overview, StoreProfile } from './home-schemas.ts';

const store = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}`;

/** Everything the settings screen saves in one request; the currency is not part of it, it is fixed. */
export interface ProfileBody {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly locales: readonly ('ar' | 'en')[];
  readonly primaryLocale: 'ar' | 'en';
  readonly logoMediaId: string | null;
}

export function createHomeApi(http: Http) {
  return {
    profile: {
      get: (storeId: string) => http.json('GET', `${store(storeId)}/profile`, { schema: StoreProfile }),
      save: (storeId: string, body: ProfileBody) => http.json('PUT', `${store(storeId)}/profile`, { body, schema: StoreProfile }),
    },
    overview: {
      get: (storeId: string) => http.json('GET', `${store(storeId)}/overview`, { schema: Overview }),
    },
  };
}
