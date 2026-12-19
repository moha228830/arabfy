// Reading what the page sends. A body is any JSON object; a field of the wrong
// type reads as absent, the way nobel's gateway reads it (a missing box and a
// wrong type are both «write something»). Anything that is not an object is
// refused by the kernel's schema step.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';

const Body = z.record(z.string(), z.unknown());
export type Body = z.infer<typeof Body>;

export function bodyOf(raw: unknown): Body {
  return parseInput(Body, raw ?? {});
}

/** A string field, or undefined when it is missing or not a string. */
export function stringField(body: Body, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' ? value : undefined;
}

export function trimmedField(body: Body, key: string): string {
  return (stringField(body, key) ?? '').trim();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The id in its one spelling, or undefined when it is not an id at all. */
export function idOf(raw: string): string | undefined {
  return UUID.test(raw) ? raw.toLowerCase() : undefined;
}

/** The session token of an `Authorization: Bearer` header. */
export function bearerOf(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  return /^Bearer\s+(\S+)$/iu.exec(header.trim())?.[1];
}
