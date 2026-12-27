// The store's activity log (spec 18.13).
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const Entry = z.object({
  id: z.string(),
  at: z.string(),
  actor: z.object({ kind: z.string(), id: z.string().nullable(), name: z.string().nullable(), removed: z.boolean() }),
  action: z.string(),
  label: z.object({ ar: z.string(), en: z.string() }),
  category: z.string(),
  outcome: z.enum(['ok', 'denied', 'failed']),
});
export type ActivityEntry = z.infer<typeof Entry>;

export const ActivityPage = z.object({ entries: z.array(Entry), next: z.string().nullable() });
export type ActivityPage = z.infer<typeof ActivityPage>;

const Choices = z.object({ people: z.array(z.object({ id: z.string(), name: z.string().nullable() })), categories: z.array(z.string()) });
export type ActivityChoices = z.infer<typeof Choices>;

export interface ActivityQuery {
  readonly cursor?: string | undefined;
  readonly actor?: string | undefined;
  readonly kind?: string | undefined;
  readonly category?: string | undefined;
  readonly outcome?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

const base = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}/activity-log`;

export function createActivityApi(http: Http) {
  return {
    activity: {
      page: (storeId: string, query: ActivityQuery) => http.json('GET', base(storeId), { query: { ...query }, schema: ActivityPage }),
      filters: (storeId: string) => http.json('GET', `${base(storeId)}/filters`, { schema: Choices }),
    },
  };
}
