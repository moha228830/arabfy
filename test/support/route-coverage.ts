// TEN-5: which routes with an id the TEN-4 test covers. TEN-4 asks, from another
// store, every route whose access names a store param. A route with an id that
// is NOT of that kind (an id in a principal-level route, say) cannot be asked the
// same way, so it must be named here with the test file that asks it. A new route
// with an id that is in neither place fails the build.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hasIdParam, type DeclaredRoute } from '../../src/kernel/http/routes.ts';
import { COMPAT_EXPLICIT_COVERAGE } from './compat-routes.ts';
import { M7_EXPLICIT_COVERAGE } from './m7-routes.ts';
import { PAYMENTS_EXPLICIT_COVERAGE } from './payments-routes.ts';
import { APPS_EXPLICIT_COVERAGE } from './apps-routes.ts';
import { REPORTS_EXPLICIT_COVERAGE } from './reports-routes.ts';

/** Route key -> the test file (relative to the repo root) that asks it from another store. */
export const EXPLICIT_COVERAGE: Readonly<Record<string, string>> = { ...COMPAT_EXPLICIT_COVERAGE, ...M7_EXPLICIT_COVERAGE, ...PAYMENTS_EXPLICIT_COVERAGE, ...APPS_EXPLICIT_COVERAGE, ...REPORTS_EXPLICIT_COVERAGE };

export async function coverageProblems(
  routes: readonly DeclaredRoute[],
  explicit: Readonly<Record<string, string>>,
  root: string,
): Promise<string[]> {
  const problems: string[] = [];
  const keys = new Set(routes.map((r) => r.key));
  for (const route of routes) {
    if (!hasIdParam(route) || route.access.kind === 'store') continue;
    const file = explicit[route.key];
    if (file === undefined) {
      problems.push(`${route.key} has an id and TEN-4 does not cover it: give it a store access, or name the test that asks it from another store`);
      continue;
    }
    const text = await readFile(join(root, file), 'utf8').catch(() => undefined);
    if (text === undefined) problems.push(`${route.key}: the named test ${file} does not exist`);
    else if (!text.includes(route.key)) problems.push(`${route.key}: ${file} does not mention the route`);
  }
  for (const key of Object.keys(explicit)) {
    if (!keys.has(key)) problems.push(`${key} is named as covered but is not a registered route`);
  }
  return problems;
}
