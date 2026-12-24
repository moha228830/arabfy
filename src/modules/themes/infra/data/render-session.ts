// The one database connection of one render (spec 11.6): arabfy_render, a
// single REPEATABLE READ READ ONLY transaction (so every query of the page sees
// one snapshot and nothing can be written), with app.store_id set for it.
//
// A render thread keeps ONE connection for its whole life ("one connection per
// render thread"). Connecting costs about 47 ms, more than most pages cost to
// render, so each render only begins a transaction on the connection the thread
// already holds and ends it with ROLLBACK, which hands the connection back. The
// isolation does not depend on the connection being new:
//   - app.store_id is set with set_config(..., true), local to the transaction,
//     so ROLLBACK removes it and the next render sets its own before it reads;
//   - a render whose BEGIN or set_config failed never gets a session, so it reads
//     nothing, and the connection it used is discarded;
//   - a connection that errored or died is discarded at close, never reused, and
//     one is only kept after a ROLLBACK that succeeded (idle, outside a transaction);
//   - it is never used by two sessions at once: an open while one is in use gets a
//     connection of its own, which its close ends.
// If the thread is killed in the middle of a render its sockets close with it and
// Postgres rolls the open transaction back: nothing stays idle in transaction.
import { createHash } from 'node:crypto';
import pg from 'pg';
import { directConnectionConfig, type DatabaseConfig } from '../../../../kernel/db/config.ts';
import { AppError } from '../../../../kernel/errors.ts';

export interface RenderSession {
  query<R extends pg.QueryResultRow>(text: string, values?: readonly unknown[]): Promise<pg.QueryResult<R>>;
  /** Ends the transaction, and the connection unless the thread keeps it. Safe to call again, and from several places at once. */
  close(): Promise<void>;
}

export interface RenderSessionOptions {
  /**
   * Keep the connection for the next session of this thread (a render worker does). Off, the
   * session owns a connection of its own and close() ends it.
   */
  readonly persistent?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A connection and what is known about it. */
interface Connection {
  readonly key: string;
  readonly client: pg.Client;
  /** True from the moment a session takes it until that session lets it go. */
  busy: boolean;
  /** The socket failed or closed: it is never used again. */
  dead: boolean;
}

/** This thread's one kept connection, if any. */
// disposable-cache: a pooled connection to Postgres kept by this thread; losing it means connecting again
let kept: Connection | undefined;

/** Everything that decides which database a connection reaches. */
function connectionKey(config: DatabaseConfig): string {
  const env = process.env;
  return JSON.stringify([config, env['PGHOST'], env['PGPORT'], env['PGHOST_DIRECT'], env['PGPORT_DIRECT'], env['PGDATABASE'], env['PGSSLMODE']]);
}

function discard(connection: Connection): Promise<void> {
  connection.dead = true;
  if (kept === connection) kept = undefined;
  return connection.client.end().catch(() => undefined);
}

function makeConnection(config: DatabaseConfig, key: string): Connection {
  const client = new pg.Client({
    ...directConnectionConfig('arabfy_render', config),
    // The role's own statement limit (db/bootstrap.sql, 2 s) is the second layer under the external kill timer.
    // Named statements keep one plan for good: these queries are the same for every store (the
    // store is read from app.store_id at run time) and planning them costs as much as running them.
    options: '-c plan_cache_mode=force_generic_plan',
  });
  const connection: Connection = { key, client, busy: true, dead: false };
  // A connection that dies must not crash the worker; the next query reports it.
  const dies = (): void => {
    connection.dead = true;
  };
  client.on('error', dies);
  client.on('end', dies);
  return connection;
}

interface Taken {
  readonly connection: Connection;
  /** The thread keeps it after the session. */
  readonly shared: boolean;
  /** It was used before: the server may have closed it while it idled. */
  readonly reused: boolean;
}

/** Takes the thread's idle connection, or makes one. */
async function acquire(config: DatabaseConfig, persistent: boolean): Promise<Taken> {
  const key = connectionKey(config);
  if (persistent) {
    if (kept !== undefined && !kept.busy && (kept.dead || kept.key !== key)) await discard(kept);
    if (kept !== undefined && !kept.busy) {
      kept.busy = true;
      return { connection: kept, shared: true, reused: true };
    }
  }
  const connection = makeConnection(config, key);
  // Claimed before it is connected, so an open that starts meanwhile takes a connection of its own.
  const shared = persistent && kept === undefined;
  if (shared) kept = connection;
  try {
    await connection.client.connect();
  } catch (error) {
    await discard(connection);
    throw error;
  }
  return { connection, shared, reused: false };
}

export async function openRenderSession(
  config: DatabaseConfig,
  storeId: string,
  options: RenderSessionOptions = {},
): Promise<RenderSession> {
  const id = storeId.toLowerCase();
  if (!UUID.test(id)) throw new AppError('invalid', 'themes.invalid_store_id');
  const persistent = options.persistent === true;

  // A kept connection may have been closed by the server while it idled: that shows at the first
  // statement, and then one fresh connection is tried. A fresh one that fails is the answer.
  for (let attempt = 0; ; attempt += 1) {
    const { connection, shared, reused } = await acquire(config, persistent);
    try {
      // One round trip. The id is a lower-case uuid (checked above), so it cannot carry SQL; the
      // setting is local to the transaction (true) and gone at its end.
      await connection.client.query(
        `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT set_config('app.store_id', '${id}', true)`,
      );
    } catch (error) {
      // No session is returned, so nothing reads; the connection may be mid-transaction: end it.
      await discard(connection);
      if (reused && attempt === 0) continue;
      throw error;
    }
    return session(connection, shared);
  }
}

// A kept connection prepares each statement once (a named statement, by hash of its text) and
// then only binds it: planning a query over the pub_* views costs 1 to 2 ms, about as much as
// running it. Plans hold no store: app.store_id is read when the statement runs, not planned in.
// Every statement here is a fixed text (values go in parameters), so the names stay few; the cap
// is only a guard against a caller that builds text from data.
const NAMED_STATEMENT_LIMIT = 200;
// disposable-cache: names of statements prepared on this thread's connection, derived from the statement text; a miss only prepares again
const statementNames = new Map<string, string>();

function statementName(text: string): string | undefined {
  const known = statementNames.get(text);
  if (known !== undefined) return known;
  if (statementNames.size >= NAMED_STATEMENT_LIMIT) return undefined;
  const name = `rs_${createHash('sha1').update(text).digest('hex').slice(0, 24)}`;
  statementNames.set(text, name);
  return name;
}

function session(connection: Connection, shared: boolean): RenderSession {
  const { client } = connection;
  let closing: Promise<void> | undefined;
  let failed = false;
  // One statement at a time, in the order asked: a template may start several loads at once,
  // and a pg client must not be given a second query while one is running.
  let tail: Promise<unknown> = Promise.resolve();

  return {
    query(text, values) {
      if (closing !== undefined) return Promise.reject(new Error('the storefront data source is closed'));
      const name = shared && values !== undefined ? statementName(text) : undefined;
      const run = tail.then(() =>
        name === undefined
          ? client.query(text, values === undefined ? undefined : [...values])
          : client.query({ name, text, values: [...(values ?? [])] }),
      );
      tail = run.catch(() => {
        // A failed statement leaves the transaction aborted or the socket doubtful: this
        // connection is not handed to the next render.
        failed = true;
      });
      return run;
    },

    close() {
      closing ??= (async () => {
        await tail;
        // The transaction only read; ROLLBACK is the cheapest way to end it. Only a connection that
        // never failed and answers it is kept: it is then idle, outside any transaction.
        let keep = shared && !failed && !connection.dead;
        if (keep) {
          try {
            await client.query('ROLLBACK');
          } catch {
            keep = false;
          }
        }
        if (keep && !connection.dead) connection.busy = false;
        else await discard(connection);
      })();
      return closing;
    },
  };
}

/** Ends the connection this thread keeps, if no session holds it (tests; a worker that stops on purpose). */
export async function closeKeptRenderConnection(): Promise<void> {
  const connection = kept;
  if (connection !== undefined && !connection.busy) await discard(connection);
}
