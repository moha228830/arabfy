import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { extractCriteria, renderYaml } from '../../tools/requirements/extract.ts';
import { check } from '../../tools/gates/requirements.gate.ts';
import { makeTree, removeTrees } from './tree.ts';

afterEach(removeTrees);

const specOk = await readFile(new URL('fixtures/spec-ok.md', import.meta.url), 'utf8');

describe('extractCriteria', () => {
  it('extracts ids, text, tests and milestones from a clean spec', () => {
    const { criteria, problems } = extractCriteria(specOk);
    expect(problems).toEqual([]);
    expect(criteria).toEqual([
      { id: 'AAA-1', text: 'first rule', tests: ['test/aaa/one.test.ts'], milestone: 'm0' },
      { id: 'AAA-2', text: 'second rule', tests: ['test/aaa/two.test.ts', 'test/aaa/extra.test.ts'], milestone: 'm0' },
      { id: 'BBB-1', text: 'third rule, generated', tests: ['test/bbb/one.test.ts'], milestone: 'm1' },
    ]);
  });

  it('fails on a duplicate id', () => {
    const spec = `${specOk}\n| AAA-1: again | \`test/x.test.ts\` |\n`;
    expect(extractCriteria(spec).problems.join('\n')).toContain('duplicate id AAA-1');
  });

  it('fails on a criterion with no test path', () => {
    const spec = specOk.replace('`test/bbb/one.test.ts`، generated', 'the gate');
    expect(extractCriteria(spec).problems.join('\n')).toContain('BBB-1 has no test path');
  });

  it('fails on a criterion no milestone claims', () => {
    const spec = specOk.replace('BBB-1،', '—،');
    expect(extractCriteria(spec).problems.join('\n')).toContain('BBB-1 is not mapped to any milestone');
  });

  it('fails on a criterion two milestones claim', () => {
    const spec = specOk.replace('BBB-1،', 'BBB-1 وAAA-2،');
    expect(extractCriteria(spec).problems.join('\n')).toContain('AAA-2 is mapped to more than one milestone');
  });

  it('fails on a milestone naming an unknown id or a range with a hole', () => {
    const unknown = specOk.replace('BBB-1،', 'BBB-1 وZZZ-9،');
    expect(extractCriteria(unknown).problems.join('\n')).toContain('milestone m1 refers to unknown id ZZZ-9');
    const hole = specOk.replace('AAA-1 إلى AAA-2', 'AAA-1 إلى AAA-3');
    expect(extractCriteria(hole).problems.join('\n')).toContain('unknown id AAA-3');
  });

  it('honours "ما عدا" exclusions', () => {
    const spec = specOk.replace('AAA-1 إلى AAA-2', 'AAA-1 إلى AAA-2 ما عدا AAA-2').replace('BBB-1،', 'BBB-1 وAAA-2،');
    const { criteria, problems } = extractCriteria(spec);
    expect(problems).toEqual([]);
    expect(criteria.find((c) => c.id === 'AAA-2')?.milestone).toBe('m1');
  });
});

const specPath = 'docs/spec/spec.md';
const yamlPath = 'docs/spec/requirements.yaml';

function goodYaml(): string {
  return renderYaml(extractCriteria(specOk).criteria);
}

describe('requirements gate', () => {
  it('passes when the yaml matches the spec and no milestone is done', async () => {
    const root = await makeTree({
      [specPath]: specOk,
      [yamlPath]: goodYaml(),
      'tools/requirements/done-milestones.json': '[]',
    });
    expect(await check(root)).toEqual([]);
  });

  it('fails when the yaml is out of sync with the spec', async () => {
    const root = await makeTree({
      [specPath]: specOk,
      [yamlPath]: goodYaml().replace('first rule', 'edited by hand'),
      'tools/requirements/done-milestones.json': '[]',
    });
    expect((await check(root)).join('\n')).toContain('out of sync');
  });

  it('fails when the yaml is missing', async () => {
    const root = await makeTree({ [specPath]: specOk, 'tools/requirements/done-milestones.json': '[]' });
    expect((await check(root)).join('\n')).toContain('requirements.yaml');
  });

  it('reports spec problems', async () => {
    const root = await makeTree({
      [specPath]: specOk.replace('`test/bbb/one.test.ts`، generated', 'the gate'),
      [yamlPath]: goodYaml(),
      'tools/requirements/done-milestones.json': '[]',
    });
    expect((await check(root)).join('\n')).toContain('BBB-1 has no test path');
  });

  it('fails when a done milestone has a missing test file, and passes when present', async () => {
    const base = { [specPath]: specOk, [yamlPath]: goodYaml(), 'tools/requirements/done-milestones.json': '["m0"]' };
    const missing = await check(await makeTree({ ...base, 'test/aaa/one.test.ts': '' }));
    expect(missing).toHaveLength(2);
    expect(missing.join('\n')).toContain('test/aaa/two.test.ts');
    expect(missing.join('\n')).toContain('test/aaa/extra.test.ts');
    const present = await check(
      await makeTree({ ...base, 'test/aaa/one.test.ts': '', 'test/aaa/two.test.ts': '', 'test/aaa/extra.test.ts': '' }),
    );
    expect(present).toEqual([]);
  });

  it('ignores missing tests of milestones that are not done', async () => {
    const root = await makeTree({
      [specPath]: specOk,
      [yamlPath]: goodYaml(),
      'tools/requirements/done-milestones.json': '["m1"]',
      'test/bbb/one.test.ts': '',
    });
    expect(await check(root)).toEqual([]);
  });

  it('takes the names of the later milestones (m20 to m39) in the done list, and refuses others', async () => {
    const base = { [specPath]: specOk, [yamlPath]: goodYaml(), 'test/bbb/one.test.ts': '' };
    expect(await check(await makeTree({ ...base, 'tools/requirements/done-milestones.json': '["m1", "m23", "m39"]' }))).toEqual([]);
    const wrong = await check(await makeTree({ ...base, 'tools/requirements/done-milestones.json': '["m40"]' }));
    expect(wrong.join('\n')).toContain('done-milestones.json');
  });
});
