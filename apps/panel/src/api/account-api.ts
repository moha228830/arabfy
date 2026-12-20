// The panel's calls for the store policies, the notices and the log of the platform team's entries.
import './zod-setup.ts';
import type { Http } from './http.ts';
import { z } from 'zod';
import { AccessLog, Marked, NoticePage, PolicyList, PolicyView, ProjectList, type PolicyKind } from './account-schemas.ts';

const store = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}`;

export interface PolicyText {
  readonly bodyAr: string;
  readonly bodyEn: string;
}

export interface NoticeQuery {
  readonly unread?: boolean;
  readonly limit?: number;
  readonly cursor?: string;
}

export function createAccountApi(http: Http) {
  return {
    policies: {
      list: (storeId: string) => http.json('GET', `${store(storeId)}/policies`, { schema: PolicyList }),
      save: (storeId: string, kind: PolicyKind, body: PolicyText) => http.json('PUT', `${store(storeId)}/policies/${kind}`, { body, schema: PolicyView }),
      /** The address of the live store (none while it is not shown to the public), to link each policy page on it. */
      liveUrl: async (storeId: string): Promise<string | undefined> => (await http.json('GET', '/api/projects', { schema: ProjectList })).projects.find((p) => p.projectId === storeId)?.liveUrl,
    },
    notifications: {
      list: (storeId: string, query: NoticeQuery = {}) =>
        http.json('GET', `${store(storeId)}/notifications`, { query: { ...(query.unread === true ? { unread: 'true' } : {}), ...(query.limit === undefined ? {} : { limit: query.limit }), ...(query.cursor === undefined ? {} : { cursor: query.cursor }) }, schema: NoticePage }),
      markRead: (storeId: string, ids?: readonly string[]) => http.json('POST', `${store(storeId)}/notifications/read`, { body: ids === undefined ? {} : { ids }, schema: Marked }),
    },
    shoppers: {
      /** Owner only: the server refuses anyone else. Answers how many orders were erased. */
      erase: (storeId: string, phone: string) => http.json('POST', `${store(storeId)}/sales/shoppers/erase`, { body: { phone }, schema: z.object({ orders: z.number().int().nonnegative() }) }),
    },
    adminAccess: {
      list: (storeId: string) => http.json('GET', `/v1/account/stores/${encodeURIComponent(storeId)}/admin-access`, { schema: AccessLog }),
    },
  };
}
