// Rewrites docs/spec/requirements.yaml from the spec's acceptance criteria.
//   node tools/requirements/generate.ts [--spec <path>] [--out <path>]
// Refuses to write when the spec has problems (duplicate ids, a criterion with no
// test, a milestone mapping error); it prints each problem and exits 1.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { countByMilestone, extractCriteria, renderYaml } from './extract.ts';

function option(name: string, fallback: string): string {
  const at = process.argv.indexOf(name);
  return at === -1 ? fallback : (process.argv[at + 1] ?? fallback);
}

const root = fileURLToPath(new URL('../..', import.meta.url));
const specPath = option('--spec', `${root}docs/spec/spec.md`);
const outPath = option('--out', `${root}docs/spec/requirements.yaml`);

const { criteria, problems } = extractCriteria(await readFile(specPath, 'utf8'));
if (problems.length > 0) {
  for (const p of problems) console.error(`spec problem: ${p}`);
  console.error(`${problems.length} spec problem(s); requirements.yaml not written`);
  process.exitCode = 1;
} else {
  await writeFile(outPath, renderYaml(criteria), 'utf8');
  const counts = [...countByMilestone(criteria)].toSorted(([a], [b]) => a.localeCompare(b)).map(([m, n]) => `${m}=${n}`);
  console.log(`wrote ${criteria.length} criteria to ${outPath} (${counts.join(' ')})`);
}
