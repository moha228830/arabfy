// The stored event schemas (spec 15.1, PLT-4): docs/design/events/<type>.v<n>.json.
// Every event written to the outbox must match the schema of its type; a type
// with no schema is refused. Within a version only additions are allowed, so an
// event is checked against the newest version of its type, and a consumer of an
// older version keeps working.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '../errors.ts';
import { validateAgainstSchema } from './schema.ts';

export { validateAgainstSchema } from './schema.ts';

export interface EventSchemaRegistry {
  latestVersion(type: string): number | undefined;
  /** Throws an AppError ('invalid') when the type has no schema or the payload does not match it. */
  check(type: string, payload: unknown): void;
}

const FILE = /^([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+)\.v([1-9][0-9]*)\.json$/u;

export function loadEventSchemas(dir: string): EventSchemaRegistry {
  const latest = new Map<string, { readonly version: number; readonly schema: unknown }>();
  for (const file of readdirSync(dir)) {
    const match = FILE.exec(file);
    if (match === null) throw new Error(`${file} in ${dir} is not named <type>.v<n>.json`);
    const type = match[1] ?? '';
    const version = Number(match[2]);
    let schema: unknown;
    try {
      schema = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    } catch {
      throw new Error(`${file} is not valid JSON`);
    }
    if ((latest.get(type)?.version ?? 0) < version) latest.set(type, { version, schema });
  }
  return {
    latestVersion: (type) => latest.get(type)?.version,
    check(type, payload) {
      const found = latest.get(type);
      if (found === undefined) throw new AppError('invalid', 'events.schema_missing', { details: { type } });
      const problems = validateAgainstSchema(found.schema, payload);
      if (problems.length > 0) throw new AppError('invalid', 'events.schema_mismatch', { details: { type, version: found.version, problems: problems.slice(0, 10) } });
    },
  };
}

const DEFAULT_DIR = fileURLToPath(new URL('../../../docs/design/events/', import.meta.url));
// disposable-cache: the schema files shipped with the program, read once; every process reads the same files
let shared: EventSchemaRegistry | undefined;

/** The registry of docs/design/events, read once. The folder ships with the program. */
export function defaultEventSchemas(): EventSchemaRegistry {
  shared ??= loadEventSchemas(DEFAULT_DIR);
  return shared;
}
