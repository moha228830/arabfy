// Gate: migrations must not weaken tenant isolation (spec section 7, TEN-3).
// A migration file fails when it
//   - contains BYPASSRLS,
//   - contains DISABLE ROW LEVEL SECURITY,
//   - creates a table with a store_id column (or adds one to a table) without
//     both ENABLE and FORCE ROW LEVEL SECURITY for that table in the same file.
// Comments are ignored, so a comment may mention these words.
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const migrationsDir = fileURLToPath(new URL('../../db/migrations', import.meta.url));

// A table name: optionally schema-qualified, each part bare or double-quoted.
const NAME = String.raw`((?:"[^"]+"|\w+)(?:\.(?:"[^"]+"|\w+))?)`;

function stripComments(sql: string): string {
  return sql.replaceAll(/\/\*[\s\S]*?\*\//g, ' ').replaceAll(/--[^\n]*/g, ' ');
}

function tableName(raw: string): string {
  return raw.replaceAll('"', '').replace(/^public\./i, '').toLowerCase();
}

/** The body of the parenthesis that opens at `open`, or '' when unbalanced. */
function balancedBody(sql: string, open: number): string {
  let depth = 0;
  for (let i = open; i < sql.length; i += 1) {
    if (sql[i] === '(') depth += 1;
    if (sql[i] === ')') {
      depth -= 1;
      if (depth === 0) return sql.slice(open + 1, i);
    }
  }
  return '';
}

/** Problems found in one migration file's text (empty when it is fine). */
export function checkMigration(file: string, original: string): string[] {
  const sql = stripComments(original);
  const problems: string[] = [];
  if (/\bBYPASSRLS\b/i.test(sql)) problems.push(`${file}: contains BYPASSRLS`);
  if (/\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(sql)) problems.push(`${file}: contains DISABLE ROW LEVEL SECURITY`);

  const tenantTables = new Set<string>();
  const create = new RegExp(String.raw`\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}\s*\(`, 'gi');
  for (const match of sql.matchAll(create)) {
    const name = match[1];
    if (name === undefined) continue;
    const open = match.index + match[0].length - 1;
    if (/\bstore_id\b/i.test(balancedBody(sql, open))) tenantTables.add(tableName(name));
  }
  const addColumn = new RegExp(
    String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${NAME}[^;]*?\bADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"?store_id\b`,
    'gi',
  );
  for (const match of sql.matchAll(addColumn)) {
    if (match[1] !== undefined) tenantTables.add(tableName(match[1]));
  }

  for (const table of tenantTables) {
    for (const verb of ['ENABLE', 'FORCE'] as const) {
      const rls = new RegExp(
        String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${NAME}\s+${verb}\s+ROW\s+LEVEL\s+SECURITY\b`,
        'gi',
      );
      const found = [...sql.matchAll(rls)].some((m) => m[1] !== undefined && tableName(m[1]) === table);
      if (!found) problems.push(`${file}: table ${table} has store_id but no ${verb} ROW LEVEL SECURITY in the same file`);
    }
  }
  return problems;
}

export async function run(dir: string = migrationsDir): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).toSorted();
  const problems: string[] = [];
  for (const file of files) {
    problems.push(...checkMigration(file, await readFile(join(dir, file), 'utf8')));
  }
  return problems;
}
