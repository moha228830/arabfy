// The composition files (src/compose/ and main.ts) only put modules together (spec 5): they are named for the capability
// they assemble, never for the milestone that built it, and they hold no query and no page. A query belongs to the
// module that owns its tables, and HTML to the module that draws it; a composition file that needs either asks the module.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MILESTONE_NAME = /^m\d+[a-z]?(?:[.-]|$)/u;
const QUERY = [/from 'kysely'/u, /\bsql\s*(?:<[^>]*>)?`/u];
// A tag in a string: the start of an element HTML draws. Type parameters (`Promise<string>`) and arrows do not match.
const HTML = /['"`][^'"`\n]*<(?:p|a|div|span|section|article|form|input|button|iframe|script|style|img|ul|ol|li|h[1-6]|strong|em|table|tr|td|label|select|option|nav|header|footer|main|body|html|head|meta|link)[\s>/][^'"`\n]*/u;

/** The problems of one composition file. `path` is relative to the repository, with forward slashes. */
export function checkComposition(path: string, source: string): string[] {
  const problems: string[] = [];
  const name = path.split('/').at(-1) ?? '';
  if (MILESTONE_NAME.test(name)) problems.push(`${path}: named for a milestone; name it for the capability it composes`);
  source.split('\n').forEach((line, index) => {
    const at = `${path}:${index + 1}`;
    if (QUERY.some((pattern) => pattern.test(line))) problems.push(`${at}: a query in a composition file; move it into the module that owns the table`);
    if (HTML.test(line)) problems.push(`${at}: HTML in a composition file; move it into the module that draws the page`);
  });
  return problems;
}

export async function run(): Promise<string[]> {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const compose = join(root, 'src', 'compose');
  const files = (await readdir(compose)).filter((file) => file.endsWith('.ts')).map((file) => `src/compose/${file}`);
  const problems: string[] = [];
  for (const path of [...files, 'src/main.ts'].toSorted()) problems.push(...checkComposition(path, await readFile(join(root, path), 'utf8')));
  return problems;
}
