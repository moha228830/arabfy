// Reads the acceptance criteria out of the spec (docs/spec/spec.md) and maps each
// to a milestone (§20.4). The spec is the source; requirements.yaml is generated.
//
// Criterion rows:   | ABC-12: <text> | `test/path.test.ts`، … |
// Milestone rows:   | **م3 <name>** | <built> | <exit condition> |
// In an exit condition a comma ("،") separates clauses; "A-1 إلى A-4" is a range;
// "ما عدا A-3" excludes ids from its clause. A clause that begins with
// "ما يخص" (only the part of) or "إعادة" (re-run of) mentions ids owned by another
// milestone and does not claim them.

export interface Criterion {
  id: string;
  text: string;
  tests: string[];
  milestone: string;
}

export interface Extraction {
  criteria: Criterion[];
  problems: string[];
}

const CRITERION_ROW = /^\|\s*([A-Z]+-\d+):\s*(.*?)\s*\|\s*([^|]*?)\s*\|\s*$/u;
const MILESTONE_ROW = /^\|\s*\*\*م(\d+)[^*]*\*\*\s*\|[^|]*\|\s*([^|]*?)\s*\|\s*$/u;
const ID_OR_RANGE = /([A-Z]+)-(\d+)(?:\s*إلى\s*(?:([A-Z]+)-)?(\d+))?/gu;

function testPaths(cell: string): string[] {
  const paths: string[] = [];
  for (const match of cell.matchAll(/`([^`]+)`/gu)) {
    const path = match[1] ?? '';
    if (path.endsWith('.ts') && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

function expandIds(text: string, problems: string[], where: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(ID_OR_RANGE)) {
    const prefix = match[1] ?? '';
    const from = Number(match[2]);
    const to = match[4] === undefined ? from : Number(match[4]);
    if (match[3] !== undefined && match[3] !== prefix) {
      problems.push(`${where}: range ${match[0]} spans two prefixes`);
      continue;
    }
    for (let n = from; n <= to; n++) ids.push(`${prefix}-${n}`);
  }
  return ids;
}

function exitIds(cell: string, problems: string[], where: string): string[] {
  const ids: string[] = [];
  for (const raw of cell.split('،')) {
    const clause = raw.trim().replace(/^و/u, '');
    if (/^(ما يخص|إعادة)/u.test(clause)) continue;
    const [included = '', excluded = ''] = clause.split('ما عدا');
    const skip = new Set(expandIds(excluded, problems, where));
    ids.push(...expandIds(included, problems, where).filter((id) => !skip.has(id)));
  }
  return ids;
}

export function extractCriteria(spec: string): Extraction {
  const problems: string[] = [];
  const rows = new Map<string, { text: string; tests: string[] }>();
  const milestones = new Map<string, Set<string>>();

  for (const line of spec.split('\n')) {
    const criterion = CRITERION_ROW.exec(line);
    if (criterion !== null) {
      const [, id = '', text = '', cell = ''] = criterion;
      if (rows.has(id)) problems.push(`duplicate id ${id}`);
      const tests = testPaths(cell);
      if (tests.length === 0) problems.push(`${id} has no test path (cell: ${cell})`);
      rows.set(id, { text, tests });
      continue;
    }
    const milestone = MILESTONE_ROW.exec(line);
    if (milestone !== null) {
      const name = `m${milestone[1] ?? ''}`;
      const ids = exitIds(milestone[2] ?? '', problems, `milestone ${name}`);
      milestones.set(name, new Set([...(milestones.get(name) ?? []), ...ids]));
    }
  }

  const owner = new Map<string, string[]>();
  for (const [name, ids] of milestones) {
    for (const id of ids) {
      if (!rows.has(id)) problems.push(`milestone ${name} refers to unknown id ${id}`);
      owner.set(id, [...(owner.get(id) ?? []), name]);
    }
  }

  const criteria: Criterion[] = [];
  for (const [id, { text, tests }] of rows) {
    const owners = owner.get(id) ?? [];
    if (owners.length === 0) problems.push(`${id} is not mapped to any milestone`);
    else if (owners.length > 1) problems.push(`${id} is mapped to more than one milestone (${owners.join(', ')})`);
    criteria.push({ id, text, tests, milestone: owners[0] ?? '' });
  }
  return { criteria, problems };
}

export const YAML_HEADER = [
  '# GENERATED from docs/spec/spec.md by tools/requirements/generate.ts.',
  '# Do not edit by hand: change the spec, then run `node tools/requirements/generate.ts`.',
  '# The requirements gate fails the build when this file differs from the spec.',
  '',
].join('\n');

export function renderYaml(criteria: readonly Criterion[]): string {
  const items = criteria.map((c) =>
    [
      `- id: ${c.id}`,
      `  milestone: ${c.milestone}`,
      `  text: ${JSON.stringify(c.text)}`,
      '  tests:',
      ...c.tests.map((t) => `    - ${t}`),
    ].join('\n'),
  );
  return `${YAML_HEADER}\n${items.join('\n\n')}\n`;
}

export function countByMilestone(criteria: readonly Criterion[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of criteria) counts.set(c.milestone, (counts.get(c.milestone) ?? 0) + 1);
  return counts;
}
