// UI-5: an answer's shape against what nobel's server recorded. A recorded body
// fixes, for each field, its JSON type; the page reads those fields and nothing
// else, so Arabfy's answer matches when every field it shares has the same type
// and every field the page reads is there.
import { readFileSync } from 'node:fs';

const RECORDED: Readonly<Record<string, unknown>> = JSON.parse(
  readFileSync(new URL('./fixtures/nobel-shapes.json', import.meta.url), 'utf8'),
);

export function recorded(route: string): unknown {
  if (!Object.hasOwn(RECORDED, route)) throw new Error(`nobel's recorded answers have nothing for ${route}`);
  return RECORDED[route];
}

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

/** What differs, as readable lines; empty when the answer has nobel's shape. */
export function shapeProblems(actual: unknown, expected: unknown, path = '$'): string[] {
  if (kindOf(actual) !== kindOf(expected)) return [`${path}: ${kindOf(actual)} where nobel sends ${kindOf(expected)}`];
  if (Array.isArray(actual) && Array.isArray(expected)) {
    const sample: unknown = expected[0];
    return sample === undefined ? [] : actual.flatMap((item, index) => shapeProblems(item, sample, `${path}[${String(index)}]`));
  }
  if (typeof actual === 'object' && actual !== null && typeof expected === 'object' && expected !== null) {
    return Object.keys(actual).flatMap((key) => (Object.hasOwn(expected, key) ? shapeProblems(Reflect.get(actual, key), Reflect.get(expected, key), `${path}.${key}`) : []));
  }
  return [];
}

/** The fields of `actual` named in `reads` that are missing. */
export function missingReads(actual: unknown, reads: readonly string[]): string[] {
  if (typeof actual !== 'object' || actual === null) return [...reads];
  return reads.filter((key) => !Object.hasOwn(actual, key));
}
