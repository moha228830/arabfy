// What the policy, notice and admin-access routes answer (spec 14, UI-9), checked before a screen sees it.
import './zod-setup.ts';
import { z } from 'zod';

export const POLICY_KINDS = ['return', 'privacy', 'contact'] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

export const PolicyView = z.object({
  kind: z.enum(POLICY_KINDS),
  bodyAr: z.string(),
  bodyEn: z.string(),
  customised: z.boolean(),
  updatedAt: z.string().nullable(),
});
export type PolicyView = z.infer<typeof PolicyView>;
export const PolicyList = z.array(PolicyView);

export const NoticeView = z.object({
  id: z.string(),
  kind: z.string(),
  message: z.string(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
});
export type NoticeView = z.infer<typeof NoticeView>;

export const NoticePage = z.object({
  items: z.array(NoticeView),
  nextCursor: z.string().nullable(),
  unread: z.number().int().nonnegative(),
});
export type NoticePage = z.infer<typeof NoticePage>;

export const Marked = z.object({ updated: z.number().int().nonnegative() });

/** One entry of the platform team into the store: when and why, never who. */
export const AccessEntry = z.object({
  id: z.string(),
  reason: z.string(),
  startedAt: z.string(),
  expiresAt: z.string(),
  /** Absent while the entry has not been left (the server leaves the key out). */
  endedAt: z.string().nullish(),
});
export type AccessEntry = z.infer<typeof AccessEntry>;
export const AccessLog = z.object({ entries: z.array(AccessEntry) });

/** The projects of the merchant page's own route: only the address of the live store is read from it. */
export const ProjectList = z.object({ projects: z.array(z.object({ projectId: z.string(), liveUrl: z.string().optional() })) });
