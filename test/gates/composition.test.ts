// The composition gate (spec 5): src/compose/ and main.ts assemble modules, named for what they assemble, with no query and no page.
import { describe, expect, it } from 'vitest';
import { checkComposition, run } from '../../tools/gates/composition.gate.ts';

describe('composition gate', () => {
  it('passes the real tree', async () => {
    expect(await run()).toEqual([]);
  });

  it.each(['src/compose/m27a.ts', 'src/compose/m7.ts', 'src/compose/m25b.ts', 'src/compose/m9-staff.ts'])('refuses a file named for a milestone: %s', (path) => {
    expect(checkComposition(path, '')).toHaveLength(1);
  });

  it.each(['src/compose/rewards.ts', 'src/compose/messaging.ts', 'src/compose/media-storage.ts'])('passes a file named for a capability: %s', (path) => {
    expect(checkComposition(path, '')).toEqual([]);
  });

  it.each([
    ['the query builder', "import { sql } from 'kysely';"],
    ['a typed query', 'const r = await sql<{ id: string }>`SELECT id FROM orders`.execute(tx);'],
    ['a plain query', 'await sql`UPDATE orders SET x = 1`.execute(tx);'],
    ['a paragraph', "const link = `<p class=\"review-link\"><a href=\"${href}\">Review</a></p>`;"],
    ['a frame', "return '<iframe src=\"x\" hidden></iframe>';"],
  ])('refuses %s', (_what, line) => {
    expect(checkComposition('src/compose/engagement.ts', line)).toHaveLength(1);
  });

  it.each([
    ['a type parameter', 'const ready: Promise<string> = load();'],
    ['a generic map', 'const seen = new Map<string, Feature>();'],
    ['a comparison', 'if (a < b && c > d) return;'],
    ['the word sql in a name', 'const sqlSafe = true;'],
  ])('passes %s', (_what, line) => {
    expect(checkComposition('src/compose/engagement.ts', line)).toEqual([]);
  });
});
