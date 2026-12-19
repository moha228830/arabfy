// The event envelope and the rule that keeps personal data out of it (spec
// section 15, EVT-2). An event carries ids and an entity version; a consumer
// reads the details when it runs, through the owning module's public API.
//
// The payload rule, precisely. A payload is a flat object, at most 20 keys.
//   Keys:   start with a lowercase letter, then letters, digits or '_' (max 40).
//           Split into words (camelCase, snake_case); none of the words may be
//           one of FORBIDDEN_KEY_WORDS (name, phone, email, address, text...).
//   Values: a UUID, or a token (/^[a-z][a-z0-9_.:-]{0,63}$/: lowercase, starts
//           with a letter, no spaces and no '@' or '+', so names, emails, phone
//           numbers and sentences are refused), a safe integer, a boolean, null,
//           or an array (max 100) of UUIDs and tokens. Nothing else: no free
//           text, no fractions, no nested objects.
// The rule cannot recognise a lowercase latin first name written as one token;
// the key-word rule and code review cover that. The type below also refuses the
// obvious keys at compile time.
import { AppError } from '../errors.ts';

export type PayloadScalar = string | number | boolean | null;
export type PayloadValue = PayloadScalar | readonly string[];
export type EventPayload = Readonly<Record<string, PayloadValue>>;

export const FORBIDDEN_KEY_WORDS: readonly string[] = [
  'name',
  'names',
  'firstname',
  'lastname',
  'fullname',
  'phone',
  'mobile',
  'tel',
  'telephone',
  'whatsapp',
  'email',
  'mail',
  'address',
  'street',
  'city',
  'note',
  'notes',
  'comment',
  'message',
  'text',
  'body',
  'description',
  'password',
];

/** Keys refused at compile time (exact names; the runtime rule also splits words). */
export type ForbiddenPayloadKey =
  | 'name'
  | 'phone'
  | 'mobile'
  | 'email'
  | 'address'
  | 'note'
  | 'message'
  | 'text'
  | 'comment';

export type NoPersonalKeys = { readonly [K in ForbiddenPayloadKey]?: never };

export interface NewEvent<P extends EventPayload = EventPayload> {
  /** 'order.created': lowercase words joined by dots. */
  readonly type: string;
  readonly entityType: string;
  readonly entityId: string;
  /** The entity's version after the change that produced this event; at least 1. */
  readonly entityVersion: number;
  readonly payload?: P & NoPersonalKeys;
}

const TYPE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const ENTITY_TYPE = /^[a-z][a-z0-9_]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[a-z][a-z0-9_.:-]{0,63}$/;
const KEY = /^[a-z][a-zA-Z0-9_]{0,39}$/;
const MAX_KEYS = 20;
const MAX_ARRAY = 100;
const MAX_VERSION = 2_147_483_647;

function invalid(code: string, details?: Record<string, unknown>): AppError {
  return new AppError('invalid', code, details === undefined ? {} : { details });
}

function keyWords(key: string): string[] {
  return key
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '');
}

function isIdOrToken(value: unknown): boolean {
  return typeof value === 'string' && (UUID.test(value) || TOKEN.test(value));
}

function isAllowedValue(value: unknown): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isSafeInteger(value);
  if (Array.isArray(value)) return value.length <= MAX_ARRAY && value.every(isIdOrToken);
  return isIdOrToken(value);
}

/** Throws an AppError ('invalid') naming the offending KEY, never the value. */
export function assertSafePayload(payload: unknown): asserts payload is EventPayload {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw invalid('events.payload_invalid');
  }
  const entries = Object.entries(payload);
  if (entries.length > MAX_KEYS) throw invalid('events.payload_invalid', { keys: entries.length });
  for (const [key, value] of entries) {
    if (!KEY.test(key)) throw invalid('events.payload_key_invalid', { key: key.slice(0, 40) });
    if (keyWords(key).some((w) => FORBIDDEN_KEY_WORDS.includes(w))) {
      throw invalid('events.payload_key_forbidden', { key });
    }
    if (!isAllowedValue(value)) throw invalid('events.payload_value_not_token', { key });
  }
}

/** Throws unless the envelope is well formed; returns the safe payload. */
export function validateEvent(event: NewEvent): EventPayload {
  if (!TYPE.test(event.type)) throw invalid('events.type_invalid');
  if (
    !ENTITY_TYPE.test(event.entityType) ||
    !UUID.test(event.entityId) ||
    !Number.isInteger(event.entityVersion) ||
    event.entityVersion < 1 ||
    event.entityVersion > MAX_VERSION
  ) {
    throw invalid('events.entity_invalid');
  }
  const payload = event.payload ?? {};
  assertSafePayload(payload);
  return payload;
}
