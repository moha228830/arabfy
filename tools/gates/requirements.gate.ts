// The spec's acceptance criteria are the requirements. This gate fails when
//  - the spec does not parse (duplicate id, no test path, milestone mapping error),
//  - docs/spec/requirements.yaml differs from what the spec generates, or
//  - a milestone listed in tools/requirements/done-milestones.json has a criterion
//    whose test file does not exist.
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractCriteria, renderYaml } from '../requirements/extract.ts';

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function parseDone(raw: string | undefined, problems: string[]): string[] {
  if (raw === undefined) {
    problems.push('tools/requirements/done-milestones.json is missing');
    return [];
  }
  const parsed: unknown = JSON.parse(raw);
  const names = Array.isArray(parsed) ? parsed.filter((m): m is string => typeof m === 'string' && /^m(?:[0-9]|[1-3][0-9])$/u.test(m)) : [];
  if (!Array.isArray(parsed) || names.length !== parsed.length) {
    problems.push('tools/requirements/done-milestones.json must be an array of milestone names "m0".."m39"');
    return [];
  }
  return names;
}

export async function check(rootDir: string): Promise<string[]> {
  const problems: string[] = [];
  const spec = await readText(join(rootDir, 'docs/spec/spec.md'));
  if (spec === undefined) return ['docs/spec/spec.md is missing'];

  const { criteria, problems: specProblems } = extractCriteria(spec);
  problems.push(...specProblems.map((p) => `spec: ${p}`));

  const yaml = await readText(join(rootDir, 'docs/spec/requirements.yaml'));
  if (yaml === undefined) problems.push('docs/spec/requirements.yaml is missing; run node tools/requirements/generate.ts');
  else if (specProblems.length === 0 && yaml !== renderYaml(criteria)) {
    problems.push('docs/spec/requirements.yaml is out of sync with the spec; run node tools/requirements/generate.ts');
  }

  const done = parseDone(await readText(join(rootDir, 'tools/requirements/done-milestones.json')), problems);
  for (const c of criteria.filter((x) => done.includes(x.milestone))) {
    for (const test of c.tests) {
      if (!(await exists(join(rootDir, test)))) problems.push(`${c.id} (${c.milestone} is done): test file ${test} does not exist`);
    }
  }
  return problems;
}

export async function run(): Promise<string[]> {
  return check(fileURLToPath(new URL('../..', import.meta.url)));
}
