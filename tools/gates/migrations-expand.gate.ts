// Gate: a new migration only expands (spec 18.1, SCL-14), so the version still running can work against the schema
// the new version migrated. From migration 0045 on, a file that
//   - drops a table or a column,
//   - renames a table or a column,
//   - makes a column mandatory (SET NOT NULL, or ADD COLUMN ... NOT NULL with no DEFAULT)
// fails unless its first line is `-- contract: <reason>`: the written permission of whoever knows no running version
// still reads what goes. A file also may not set lock_timeout: the runner sets it for every file, so it cannot be
// forgotten or switched off. Earlier migrations are history and are not checked.
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const migrationsDir = fileURLToPath(new URL('../../db/migrations', import.meta.url));
const FIRST_CHECKED = 45;
const PERMISSION = /^--[ \t]*contract:[ \t]*\S/;
// What may follow DROP in an ALTER TABLE without losing a column.
const KEEPS_COLUMN = String.raw`(?:CONSTRAINT|DEFAULT|NOT|IDENTITY|EXPRESSION)\b`;

function stripComments(sql: string): string {
  return sql.replaceAll(/\/\*[\s\S]*?\*\//g, ' ').replaceAll(/--[^\n]*/g, ' ');
}

function contractsIn(sql: string): string[] {
  const found: string[] = [];
  if (/\bDROP\s+TABLE\b/i.test(sql)) found.push('drops a table');
  for (const statement of sql.split(';').filter((s) => /\bALTER\s+TABLE\b/i.test(s))) {
    if (new RegExp(String.raw`\bDROP\s+(?:COLUMN\b|(?!${KEEPS_COLUMN})\w)`, 'i').test(statement)) found.push('drops a column');
    if (/\bRENAME\s+(?!CONSTRAINT\b)/i.test(statement)) found.push('renames a table or a column');
    const mandatory = /\bSET\s+NOT\s+NULL\b/i.test(statement);
    // A test inside a check (`x IS NOT NULL`) makes no column mandatory, and neither does an added constraint.
    const columns = statement.replaceAll(/\bIS\s+(?:NOT\s+)?NULL\b/gi, ' ');
    const addedMandatory = /\bADD\s+(?!CONSTRAINT\b)(?:COLUMN\s+)?[^;]*\bNOT\s+NULL\b/i.test(columns) && !/\bDEFAULT\b/i.test(columns);
    if (mandatory || addedMandatory) found.push('makes a column mandatory');
  }
  return [...new Set(found)];
}

/** Problems found in one migration file's text (empty when it is fine). */
export function checkExpand(file: string, original: string): string[] {
  if (Number(file.slice(0, 4)) < FIRST_CHECKED) return [];
  const sql = stripComments(original);
  const problems: string[] = [];
  const firstLine = original.split('\n', 1)[0] ?? '';
  if (!PERMISSION.test(firstLine)) {
    for (const what of contractsIn(sql)) {
      problems.push(`${file}: ${what}; the first line must be "-- contract: <reason>" to allow it`);
    }
  }
  if (/\block_timeout\b/i.test(sql)) problems.push(`${file}: sets lock_timeout; the runner sets it for every file`);
  return problems;
}

export async function run(dir: string = migrationsDir): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).toSorted();
  const problems: string[] = [];
  for (const file of files) problems.push(...checkExpand(file, await readFile(join(dir, file), 'utf8')));
  return problems;
}
