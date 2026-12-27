// Reading a store's activity (spec 18.13): newest first, one page at a time by a cursor, filtered by who, what kind, how
// it ended and the days. Needs `read_activity`, which only the owner and a role the owner gave it hold. A person's
// e-mail is read from the team as it is now: whoever left or was erased shows as such, without it.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { PAGE_SIZE, PERSON_KINDS, type ActivityActor, type ActivityEntry, type ActivityPage, type Outcome } from '../domain/entry.ts';
import { actionsOf, describeAction } from '../domain/describe.ts';
import { CATEGORIES, type Category } from '../domain/labels.ts';
import type { ActivityQuery, ActivityReader, ActivityRow, ActorNames } from './ports.ts';

export interface ActivityFilters {
  readonly cursor?: string | undefined;
  /** An account id of a person. */
  readonly actor?: string | undefined;
  /** An actor kind, for the ones that are not people (`ai_job`, `platform_admin`, …). */
  readonly kind?: string | undefined;
  readonly category?: string | undefined;
  readonly outcome?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

export interface ActivityDeps {
  readonly reader: ActivityReader;
  readonly zoneOf: (currency: string) => string;
  /** The names of the team's people. */
  readonly people: ActorNames;
  /** Names for other kinds of actor (an API key, say), by kind. A kind with none is shown by its kind alone. */
  readonly names?: Readonly<Record<string, ActorNames>>;
}

export interface ActivityFilterChoices {
  readonly people: readonly { readonly id: string; readonly name: string | null }[];
  readonly categories: readonly Category[];
}

export interface ActivityService {
  page(actor: Actor | undefined, filters: ActivityFilters): Promise<ActivityPage>;
  choices(actor: Actor | undefined): Promise<ActivityFilterChoices>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const AT_TEXT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/u;

const reader = (actor: Actor | undefined): Actor => requireScope(actor, actor?.storeId ?? '', 'read_activity');

const bad = (): AppError => new AppError('invalid', 'request.invalid');

function isDay(value: string): boolean {
  return DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
}

function cursorOf(row: ActivityRow): string {
  return Buffer.from(`${row.atText}|${row.id}`, 'utf8').toString('base64url');
}

function readCursor(cursor: string): { atText: string; id: string } {
  const [atText = '', id = '', ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (rest.length > 0 || !AT_TEXT.test(atText) || !UUID.test(id)) throw bad();
  return { atText, id };
}

const isCategory = (value: string): value is Category => (CATEGORIES as readonly string[]).includes(value);
const isOutcome = (value: string): value is Outcome => value === 'ok' || value === 'denied' || value === 'failed';

function queryOf(filters: ActivityFilters): ActivityQuery {
  const { cursor, actor, kind, category, outcome, from, to } = filters;
  if (actor !== undefined && !UUID.test(actor)) throw bad();
  if (category !== undefined && !isCategory(category)) throw bad();
  if (outcome !== undefined && !isOutcome(outcome)) throw bad();
  if ((from !== undefined && !isDay(from)) || (to !== undefined && !isDay(to))) throw bad();
  return {
    limit: PAGE_SIZE + 1,
    ...(cursor === undefined ? {} : { after: readCursor(cursor) }),
    ...(actor === undefined ? {} : { actorId: actor }),
    ...(kind === undefined ? {} : { actorKind: kind }),
    ...(category === undefined ? {} : category === 'ai' ? { actionPrefix: 'TOOL ' } : { actions: actionsOf(category) }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

const isPerson = (kind: string | null): boolean => (PERSON_KINDS as readonly string[]).includes(kind ?? '');

async function actorsOf(deps: ActivityDeps, storeId: string, rows: readonly ActivityRow[]): Promise<(row: ActivityRow) => ActivityActor> {
  const team = new Set(await deps.reader.team(storeId));
  const idsBy = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.actorId === null) continue;
    const key = isPerson(row.actorKind) ? 'person' : (row.actorKind ?? '');
    let ids = idsBy.get(key);
    if (ids === undefined) idsBy.set(key, (ids = new Set()));
    ids.add(row.actorId);
  }
  const found = new Map<string, ReadonlyMap<string, string>>();
  for (const [key, ids] of idsBy) {
    const source = key === 'person' ? deps.people : deps.names?.[key];
    if (source === undefined) continue;
    const asked = key === 'person' ? [...ids].filter((id) => team.has(id)) : [...ids];
    found.set(key, asked.length === 0 ? new Map() : await source(storeId, asked));
  }
  return (row) => {
    const kind = row.actorKind ?? 'worker';
    const person = isPerson(row.actorKind);
    const removed = person && row.actorId !== null && !team.has(row.actorId);
    const name = row.actorId === null || removed ? null : (found.get(person ? 'person' : kind)?.get(row.actorId) ?? null);
    // The platform's own people are not named to the merchant: their ids stay with the platform.
    return { kind, id: kind === 'platform_admin' ? null : row.actorId, name, removed };
  };
}

export function createActivityService(deps: ActivityDeps): ActivityService {
  return {
    async page(actor, filters) {
      const checked = reader(actor);
      const query = queryOf(filters);
      const currency = await deps.reader.currencyOf(checked.storeId);
      const rows = await deps.reader.lines(checked.storeId, currency === undefined ? 'UTC' : deps.zoneOf(currency), query);
      const shown = rows.slice(0, PAGE_SIZE);
      const actorOf = await actorsOf(deps, checked.storeId, shown);
      const entries = shown.map((row): ActivityEntry => {
        const { category, words } = describeAction(row.action);
        return {
          id: row.id,
          at: row.at.toISOString(),
          actor: actorOf(row),
          action: row.action,
          label: { ar: words[0], en: words[1] },
          category,
          outcome: row.outcome === 'denied' || row.outcome === 'failed' ? row.outcome : 'ok',
        };
      });
      const last = shown.at(-1);
      return { entries, next: rows.length > PAGE_SIZE && last !== undefined ? cursorOf(last) : null };
    },
    async choices(actor) {
      const checked = reader(actor);
      const team = await deps.reader.team(checked.storeId);
      const names = team.length === 0 ? new Map<string, string>() : await deps.people(checked.storeId, team);
      return { people: team.map((id) => ({ id, name: names.get(id) ?? null })), categories: CATEGORIES };
    },
  };
}
