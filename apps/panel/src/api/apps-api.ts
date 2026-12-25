// The panel's calls for the apps of a store (spec 18.4): the list, the steps of an app's life, and the settings and keys. A key is
// sent once and never comes back: the answer says only that it is kept, and its last four characters when it is long enough.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const store = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}/apps`;

const Words = z.object({ ar: z.string(), en: z.string() });

export const AppField = z.object({
  key: z.string(),
  label: Words,
  help: Words.nullable(),
  secret: z.boolean(),
  required: z.boolean(),
  maxLength: z.number(),
  value: z.string().nullable(),
  isSet: z.boolean(),
  hint: z.string().nullable(),
});
export type AppField = z.infer<typeof AppField>;

export const AppState = z.enum(['not_installed', 'installed', 'configured', 'enabled', 'paused']);
export type AppState = z.infer<typeof AppState>;

export const AppView = z.object({
  id: z.string(),
  kind: z.string(),
  name: Words,
  description: Words,
  countries: z.array(z.string()),
  currencies: z.array(z.string()),
  state: AppState,
  installable: z.boolean(),
  fields: z.array(AppField),
  notifyUrl: z.string(),
  events: z.array(z.string()),
});
export type AppView = z.infer<typeof AppView>;

export const AppsList = z.object({ apps: z.array(AppView) });
export type AppsList = z.infer<typeof AppsList>;

export function createAppsApi(http: Http) {
  const step = (storeId: string, appId: string, name: 'enable' | 'pause' | 'resume' | 'install') => http.json('POST', `${store(storeId)}/${encodeURIComponent(appId)}/${name}`, { schema: AppView });
  return {
    apps: {
      list: (storeId: string) => http.json('GET', store(storeId), { schema: AppsList }),
      install: (storeId: string, appId: string) => step(storeId, appId, 'install'),
      /** The fields typed; a field left out keeps what it had (a key is never sent again unless the merchant types a new one). */
      save: (storeId: string, appId: string, fields: Readonly<Record<string, string>>) => http.json('PUT', `${store(storeId)}/${encodeURIComponent(appId)}/settings`, { body: { fields }, schema: AppView }),
      enable: (storeId: string, appId: string) => step(storeId, appId, 'enable'),
      pause: (storeId: string, appId: string) => step(storeId, appId, 'pause'),
      resume: (storeId: string, appId: string) => step(storeId, appId, 'resume'),
      remove: (storeId: string, appId: string) => http.json('DELETE', `${store(storeId)}/${encodeURIComponent(appId)}`, { schema: AppView }),
    },
  };
}
