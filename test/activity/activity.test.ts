// The merchant's read of the activity log (spec 18.13, ACT-1, ACT-3, ACT-4) on real Postgres: lines as the modules and
// the HTTP edge write them, read through row level security.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_SCOPES, STAFF_GROUP_NAMES, scopesOfGroups, type Actor, type Scope } from '../../src/kernel/actor.ts';
import { createActivityService, PAGE_SIZE, type ActivityEntry, type ActivityService } from '../../src/modules/activity/index.ts';
import { createPostgresActivityReader } from '../../src/modules/activity/infra/postgres-activity.ts';
import { timeZoneOf } from '../../src/modules/overview/index.ts';
import { isCurrencyCode } from '../../src/kernel/money/currencies.ts';
import { account, createRig, ensureAccount, makeStore, ownerActor, type Rig } from '../stores/kit.ts';

let rig: Rig;
let service: ActivityService;
const apiKeyId = randomUUID();

beforeAll(async () => {
  rig = await createRig();
  service = createActivityService({
    reader: createPostgresActivityReader(rig.td.db),
    zoneOf: (currency) => (isCurrencyCode(currency) ? timeZoneOf(currency) : 'UTC'),
    people: async (_storeId, ids) => {
      const { rows } = await rig.td.admin.query<{ id: string; email: string }>('SELECT id, email FROM accounts WHERE id = ANY($1)', [[...ids]]);
      return new Map(rows.map((r) => [r.id, r.email]));
    },
    names: { api_key: (_storeId, ids) => Promise.resolve(new Map(ids.filter((id) => id === apiKeyId).map((id) => [id, 'Warehouse key']))) },
  });
});

afterAll(async () => {
  await rig.td.drop();
});

interface Line {
  readonly actorId?: string | null;
  readonly kind?: string;
  readonly action?: string;
  readonly outcome?: string | null;
  readonly at?: string;
}

async function add(storeId: string, line: Line): Promise<string> {
  const id = randomUUID();
  await rig.td.admin.query(
    `INSERT INTO audit_log (store_id, id, actor_id, actor_kind, action, entity_type, outcome, created_at) VALUES ($1, $2, $3, $4, $5, 'test', $6, $7)`,
    [storeId, id, line.actorId ?? null, line.kind ?? 'owner', line.action ?? 'store.renamed', line.outcome ?? null, line.at ?? '2027-01-10T10:00:00Z'],
  );
  return id;
}

async function shop(): Promise<{ actor: Actor; storeId: string; ownerId: string }> {
  const { owner, store } = await makeStore(rig);
  return { actor: ownerActor(owner, store.id), storeId: store.id, ownerId: owner.id };
}

const ids = (entries: readonly ActivityEntry[]): string[] => entries.map((e) => e.id);

async function everyPage(actor: Actor, filters: Parameters<ActivityService['page']>[1] = {}): Promise<ActivityEntry[]> {
  const all: ActivityEntry[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await service.page(actor, { ...filters, cursor });
    all.push(...page.entries);
    if (page.next === null) return all;
    expect(page.entries).toHaveLength(PAGE_SIZE);
    cursor = page.next;
  }
}

/** The lines these tests wrote (making the store writes one of its own). */
const mine = (entries: readonly ActivityEntry[], written: ReadonlySet<string>): ActivityEntry[] => entries.filter((e) => written.has(e.id));

describe('the activity log', () => {
  it('lists newest first, in pages by a cursor, without repeating or skipping lines of the same instant', async () => {
    const { actor, storeId, ownerId } = await shop();
    const written = new Set<string>();
    // Ties on purpose: many lines share an instant, and microseconds separate others.
    for (let i = 0; i < 120; i += 1) written.add(await add(storeId, { actorId: ownerId, at: `2027-01-11T10:00:00.${String(100000 + Math.floor(i / 7)).slice(0, 6)}Z` }));
    const all = mine(await everyPage(actor), written);
    expect(all).toHaveLength(120);
    expect(new Set(ids(all)).size).toBe(120);
    const stored = await rig.td.admin.query<{ id: string }>('SELECT id FROM audit_log WHERE store_id = $1 AND id = ANY($2) ORDER BY created_at DESC, id DESC', [storeId, [...written]]);
    expect(ids(all)).toEqual(stored.rows.map((r) => r.id));
    await expect(service.page(actor, { cursor: 'not-a-cursor' })).rejects.toMatchObject({ code: 'request.invalid' });
  });

  it('filters by who, what kind of action, how it ended and the days in the store’s own time zone', async () => {
    const { actor, storeId, ownerId } = await shop();
    const member = account();
    await ensureAccount(rig.td, member);
    await rig.service.inviteStaff(actor, { accountId: member.id, groups: ['orders'] });
    const a = await add(storeId, { actorId: ownerId, action: 'member.removed', at: '2027-03-05T22:30:00Z' });
    const b = await add(storeId, { actorId: member.id, kind: 'staff', action: 'store.renamed', outcome: 'denied', at: '2027-03-06T10:00:00Z' });
    const c = await add(storeId, { kind: 'ai_job', actorId: randomUUID(), action: 'TOOL write_page', outcome: 'failed', at: '2027-03-07T10:00:00Z' });
    const written = new Set([a, b, c]);
    const found = async (filters: Parameters<ActivityService['page']>[1]): Promise<string[]> => ids(mine((await service.page(actor, filters)).entries, written));
    expect(await found({ actor: member.id })).toEqual([b]);
    expect(await found({ kind: 'ai_job' })).toEqual([c]);
    expect(await found({ category: 'team' })).toEqual([a]);
    expect(await found({ category: 'ai' })).toEqual([c]);
    expect(await found({ outcome: 'ok' })).toEqual([a]);
    expect(await found({ outcome: 'denied' })).toEqual([b]);
    expect(await found({ outcome: 'failed' })).toEqual([c]);
    // 22:30 UTC on the 5th is already the 6th in the store's zone (UTC+2 or later).
    expect(await found({ from: '2027-03-06', to: '2027-03-06' })).toEqual([b, a]);
    expect(await found({ to: '2027-03-05' })).toEqual([]);
    for (const bad of [{ from: '2027-13-40' }, { outcome: 'maybe' }, { category: 'x' }, { actor: 'me' }]) await expect(service.page(actor, bad)).rejects.toMatchObject({ code: 'request.invalid' });
    const choices = await service.choices(actor);
    expect(choices.people.map((p) => p.id).toSorted()).toEqual([ownerId, member.id].toSorted());
    expect(choices.people.find((p) => p.id === member.id)?.name).toBe(`${member.id}@seed.test`);
  });

  it('reads names as they are now: who left, the platform team, a kind it does not know, and never another store’s lines', async () => {
    const { actor, storeId, ownerId } = await shop();
    const other = await shop();
    const gone = account();
    await ensureAccount(rig.td, gone);
    await rig.service.inviteStaff(actor, { accountId: gone.id, groups: ['orders'] });
    await rig.service.removeMember(actor, { accountId: gone.id });
    await rig.td.admin.query('ALTER TABLE audit_log DROP CONSTRAINT audit_log_actor_kind_check');
    const left = await add(storeId, { actorId: gone.id, kind: 'staff', at: '2027-04-01T10:00:00Z' });
    const platform = await add(storeId, { actorId: randomUUID(), kind: 'platform_admin', at: '2027-04-02T10:00:00Z' });
    const key = await add(storeId, { actorId: apiKeyId, kind: 'api_key', at: '2027-04-03T10:00:00Z' });
    const unknown = await add(storeId, { actorId: randomUUID(), kind: 'robot', at: '2027-04-04T10:00:00Z' });
    const mineId = await add(storeId, { actorId: ownerId, at: '2027-04-05T10:00:00Z' });
    const theirs = await add(other.storeId, { actorId: other.ownerId, at: '2027-04-06T10:00:00Z' });
    const by = new Map((await everyPage(actor)).map((e) => [e.id, e]));
    expect(by.get(left)?.actor).toEqual({ kind: 'staff', id: gone.id, name: null, removed: true });
    expect(by.get(platform)?.actor).toEqual({ kind: 'platform_admin', id: null, name: null, removed: false });
    expect(by.get(key)?.actor).toEqual({ kind: 'api_key', id: apiKeyId, name: 'Warehouse key', removed: false });
    expect(by.get(unknown)?.actor).toMatchObject({ kind: 'robot', name: null, removed: false });
    expect(by.get(mineId)?.actor).toMatchObject({ name: `${ownerId}@seed.test` });
    expect(by.get(mineId)?.label.en).toBe('The store was renamed');
    expect(by.has(theirs)).toBe(false);
    expect(await service.page(other.actor, {}).then((p) => ids(p.entries))).not.toContain(mineId);
  });

  it('is read with read_activity alone: the owner holds it, no built-in group does', async () => {
    const { actor, storeId } = await shop();
    const as = (scopes: Iterable<Scope>): Actor => ({ kind: 'staff', id: randomUUID(), storeId, scopes: new Set(scopes) });
    expect(OWNER_SCOPES.has('read_activity')).toBe(true);
    for (const group of STAFF_GROUP_NAMES) expect(scopesOfGroups([group]).has('read_activity'), group).toBe(false);
    await expect(service.page(undefined, {})).rejects.toMatchObject({ code: 'actor.missing' });
    await expect(service.page(as(scopesOfGroups(STAFF_GROUP_NAMES)), {})).rejects.toMatchObject({ code: 'actor.scope_missing' });
    await expect(service.choices(as(['read_orders']))).rejects.toMatchObject({ code: 'actor.scope_missing' });
    await expect(service.page(as(['read_activity']), {})).resolves.toBeDefined();
    await expect(service.page(actor, {})).resolves.toBeDefined();
  });
});
