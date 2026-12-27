// Where a theme version came from (spec 11.4.1): how it was made, by whom, and a short line about it. Written once
// with the version and never changed; the history lists it.
export const VERSION_SOURCES = ['ai', 'editor', 'code', 'starter', 'restore'] as const;
export type VersionSource = (typeof VERSION_SOURCES)[number];

export const ACTOR_KINDS = ['owner', 'staff', 'ai_job', 'platform_admin', 'app', 'system', 'api_key'] as const;
export type VersionActorKind = (typeof ACTOR_KINDS)[number];

export interface Provenance {
  readonly source: VersionSource;
  readonly actorKind: VersionActorKind;
  /** The account, staff member or job that did it; absent for the platform itself. */
  readonly actorId?: string | undefined;
  /** A short human line, at most {@link MAX_SUMMARY} characters. */
  readonly summary?: string | undefined;
}

export const MAX_SUMMARY = 300;

/** What an older caller gets when it names nothing: an edit by the platform. */
export const UNKNOWN_PROVENANCE: Provenance = { source: 'editor', actorKind: 'system' };

/** A summary the column will take: one trimmed line, cut to the limit. */
export function clipSummary(text: string | undefined): string | undefined {
  const line = text?.replaceAll(/\s+/gu, ' ').trim();
  if (line === undefined || line === '') return undefined;
  return line.length > MAX_SUMMARY ? `${line.slice(0, MAX_SUMMARY - 1)}…` : line;
}
