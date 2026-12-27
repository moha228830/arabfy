// What the store's activity log shows (spec 18.13): who, what, when and how it ended. A line holds no more than the audit
// line does; the person's name is read when it is shown, never stored with it.
export type Outcome = 'ok' | 'denied' | 'failed';

export interface ActivityActor {
  /** The actor kind of the audit line: `owner`, `staff`, `ai_job`, `platform_admin`, `app`, or one added later. */
  readonly kind: string;
  readonly id: string | null;
  /** Read at display time; null when the kind has no name, or the person is no longer on the team. */
  readonly name: string | null;
  /** A person who was on the team (or erased) and no longer is. */
  readonly removed: boolean;
}

export interface ActivityEntry {
  readonly id: string;
  readonly at: string;
  readonly actor: ActivityActor;
  readonly action: string;
  readonly label: { readonly ar: string; readonly en: string };
  readonly category: string;
  readonly outcome: Outcome;
}

export interface ActivityPage {
  readonly entries: readonly ActivityEntry[];
  /** Where the next (older) page starts; null when there is none. */
  readonly next: string | null;
}

export const PAGE_SIZE = 50;

/** The kinds of actor that are people of the store: their names come from the team. */
export const PERSON_KINDS = ['owner', 'staff', 'account'] as const;
