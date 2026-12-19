// Reading untrusted JSON off the wire without casts: each helper narrows an
// `unknown` to what it checks, and nothing else.

export type JsonRecord = Readonly<Record<string, unknown>>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function recordOf(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

export function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Text off the wire as one bounded log line: no control character can forge another. */
export function logText(text: string, max = 160): string {
  let line = '';
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    line += code < 0x20 || code === 0x7f ? ' ' : character;
  }
  return line.replaceAll(/ {2,}/g, ' ').slice(0, max);
}
