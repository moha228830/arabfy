// Catches the SQL the program really sends (SCL-17) and asks Postgres how it would run it: the same role, the same
// `app.store_id`, the same values. It wraps pg's Client.query, which every pool, Kysely's and the render thread's, ends in.
import pg from 'pg';
import { connectionConfig } from '../../src/kernel/db/config.ts';
import { DB_ROLES, type DbRole } from '../../src/kernel/db/roles.ts';

export interface Captured {
  readonly label: string;
  readonly role: DbRole;
  readonly storeId: string | undefined;
  readonly text: string;
  readonly values: readonly unknown[];
}

/** What EXPLAIN can describe: a query or a write, not a transaction command, a setting or the set_config that scopes a store. */
const EXPLAINABLE = /^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE|VALUES)\b(?!\s+(?:set_config|pg_))/iu;
const STORE_LITERAL = /set_config\('app\.store_id', '([0-9a-f-]{36})'/iu;

export interface PlanRecorder {
  /** Statements sent from now on are filed under `label`. */
  label(label: string): void;
  captured(): readonly Captured[];
  stop(): void;
}

function textOf(first: unknown): string | undefined {
  if (typeof first === 'string') return first;
  const text: unknown = typeof first === 'object' && first !== null ? Reflect.get(first, 'text') : undefined;
  return typeof text === 'string' ? text : undefined;
}

function valuesOf(first: unknown, second: unknown): readonly unknown[] {
  const given: unknown = typeof first === 'string' ? second : typeof first === 'object' && first !== null ? Reflect.get(first, 'values') : undefined;
  return Array.isArray(given) ? given : [];
}

function roleOf(client: object): DbRole | undefined {
  const user: unknown = Reflect.get(client, 'user');
  return DB_ROLES.find((role) => role === user && role !== 'arabfy_migrator');
}

export function recordQueries(): PlanRecorder {
  const original: unknown = Reflect.get(pg.Client.prototype, 'query');
  if (typeof original !== 'function') throw new Error('pg.Client.query was not found');
  const seen = new Map<string, Captured>();
  const storeOf = new WeakMap<object, string>();
  let current = 'unlabelled';
  Reflect.set(pg.Client.prototype, 'query', function (this: pg.Client, ...args: unknown[]): unknown {
    const text = textOf(args[0]);
    const values = valuesOf(args[0], args[1]);
    if (text !== undefined) {
      if (/set_config\('app\.store_id'/iu.test(text)) storeOf.set(this, STORE_LITERAL.exec(text)?.[1] ?? String(values[0]));
      const role = roleOf(this);
      if (role !== undefined && EXPLAINABLE.test(text)) {
        const key = `${current}\0${role}\0${text}`;
        if (!seen.has(key)) seen.set(key, { label: current, role, storeId: storeOf.get(this), text, values });
      }
    }
    return Reflect.apply(original, this, args);
  });
  return {
    label: (label) => void (current = label),
    captured: () => [...seen.values()],
    stop: () => void Reflect.set(pg.Client.prototype, 'query', original),
  };
}

interface PlanNode {
  readonly 'Node Type'?: string;
  readonly 'Relation Name'?: string;
  readonly Plans?: readonly PlanNode[];
}

/** Every relation a plan reads with a sequential scan. */
export function seqScans(node: PlanNode): string[] {
  const here = node['Node Type'] === 'Seq Scan' && node['Relation Name'] !== undefined ? [node['Relation Name']] : [];
  return [...here, ...(node.Plans ?? []).flatMap(seqScans)];
}

/**
 * The plan Postgres picks for a captured statement, run as the role that sent it with its store set. Sequential scans are
 * switched off for the planning: one that still appears is a table no index can serve, whatever the row counts are today.
 */
export async function planOf(captured: Captured, database: string): Promise<PlanNode> {
  const client = new pg.Client(connectionConfig(captured.role, { database }));
  await client.connect();
  try {
    await client.query('BEGIN');
    if (captured.storeId !== undefined) await client.query("SELECT set_config('app.store_id', $1, true)", [captured.storeId]);
    await client.query('SET LOCAL enable_seqscan = off');
    const result = await client.query<{ 'QUERY PLAN': { Plan: PlanNode }[] }>({ text: `EXPLAIN (FORMAT JSON) ${captured.text}`, values: [...captured.values] });
    return result.rows[0]?.['QUERY PLAN'][0]?.Plan ?? {};
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}
