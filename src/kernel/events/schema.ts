// A small JSON Schema validator for event payloads (spec 15.1, PLT-4): the
// subset the stored schemas use. Problems name the key and the rule, never the
// value, because a value may be an id the log should not carry.
//
// Supported: type (one or a list: object, array, string, integer, number,
// boolean, null), properties, required, additionalProperties (boolean),
// enum, items, maxItems, minItems, minLength, maxLength, pattern, format
// 'uuid', minimum, maximum. Anything else in a schema is ignored, so a schema
// may carry titles and notes.
type Json = unknown;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isObject(value: Json): value is Record<string, Json> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeName(value: Json): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function matchesType(value: Json, wanted: string): boolean {
  const actual = typeName(value);
  return actual === wanted || (wanted === 'number' && actual === 'integer');
}

function checkString(schema: Record<string, Json>, value: string, at: string, out: string[]): void {
  if (typeof schema['minLength'] === 'number' && value.length < schema['minLength']) out.push(`${at}: shorter than ${String(schema['minLength'])}`);
  if (typeof schema['maxLength'] === 'number' && value.length > schema['maxLength']) out.push(`${at}: longer than ${String(schema['maxLength'])}`);
  if (typeof schema['pattern'] === 'string' && !new RegExp(schema['pattern'], 'u').test(value)) out.push(`${at}: does not match its pattern`);
  if (schema['format'] === 'uuid' && !UUID.test(value)) out.push(`${at}: not a uuid`);
}

function checkNumber(schema: Record<string, Json>, value: number, at: string, out: string[]): void {
  if (typeof schema['minimum'] === 'number' && value < schema['minimum']) out.push(`${at}: below ${String(schema['minimum'])}`);
  if (typeof schema['maximum'] === 'number' && value > schema['maximum']) out.push(`${at}: above ${String(schema['maximum'])}`);
}

function check(schema: Json, value: Json, at: string, out: string[]): void {
  if (!isObject(schema)) return;
  const wanted = schema['type'];
  const types = typeof wanted === 'string' ? [wanted] : Array.isArray(wanted) ? wanted.filter((t): t is string => typeof t === 'string') : [];
  if (types.length > 0 && !types.some((t) => matchesType(value, t))) {
    out.push(`${at}: expected ${types.join(' or ')}, got ${typeName(value)}`);
    return;
  }
  const allowed = schema['enum'];
  if (Array.isArray(allowed) && !allowed.includes(value)) out.push(`${at}: not one of the allowed values`);
  if (typeof value === 'string') checkString(schema, value, at, out);
  if (typeof value === 'number') checkNumber(schema, value, at, out);
  if (Array.isArray(value)) {
    if (typeof schema['maxItems'] === 'number' && value.length > schema['maxItems']) out.push(`${at}: more than ${String(schema['maxItems'])} items`);
    if (typeof schema['minItems'] === 'number' && value.length < schema['minItems']) out.push(`${at}: fewer than ${String(schema['minItems'])} items`);
    value.forEach((item, index) => check(schema['items'], item, `${at}[${String(index)}]`, out));
  }
  if (isObject(value)) {
    const required = schema['required'];
    if (Array.isArray(required)) {
      for (const key of required) if (typeof key === 'string' && !Object.hasOwn(value, key)) out.push(`${at === '' ? '' : `${at}.`}${key}: required`);
    }
    const properties = schema['properties'];
    for (const [key, sub] of Object.entries(isObject(properties) ? properties : {})) {
      if (Object.hasOwn(value, key)) check(sub, value[key], at === '' ? key : `${at}.${key}`, out);
    }
    if (schema['additionalProperties'] === false) {
      const known = isObject(properties) ? properties : {};
      for (const key of Object.keys(value)) if (!Object.hasOwn(known, key)) out.push(`${at === '' ? '' : `${at}.`}${key}: not allowed`);
    }
  }
}

/** The problems with `value` under `schema`; empty when it matches. */
export function validateAgainstSchema(schema: unknown, value: unknown): string[] {
  const problems: string[] = [];
  check(schema, value, '', problems);
  return problems;
}
