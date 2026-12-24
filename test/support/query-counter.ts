// Counts what the application sends to Postgres while a piece of work runs: every statement the driver is
// given on any connection of this process (a transaction is BEGIN, its work and COMMIT, and each counts).
// Work done by other threads (the render workers) is not seen: they have their own driver.
import pg from 'pg';

/** The text of a statement as the driver is given it: a string, or a config object with `text`. */
function textOf(first: unknown): string {
  if (typeof first === 'string') return first;
  const text: unknown = typeof first === 'object' && first !== null ? Reflect.get(first, 'text') : undefined;
  return typeof text === 'string' ? text : '';
}

/** Runs `work` and answers its result with the statements sent meanwhile. The driver is put back even if `work` throws. */
export async function countStatements<T>(work: () => Promise<T>): Promise<{ readonly result: T; readonly statements: readonly string[] }> {
  const original: unknown = Reflect.get(pg.Client.prototype, 'query');
  if (typeof original !== 'function') throw new Error('the driver has no query');
  const statements: string[] = [];
  Reflect.set(pg.Client.prototype, 'query', function counted(this: unknown, ...args: unknown[]): unknown {
    statements.push(textOf(args[0]));
    return Reflect.apply(original, this, args);
  });
  try {
    return { result: await work(), statements };
  } finally {
    Reflect.set(pg.Client.prototype, 'query', original);
  }
}
