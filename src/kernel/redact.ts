// What may reach a log line (spec 17, SEC-1): a shopper's name, phone, address and email never do, nor a request body,
// a cookie or a token. Two choke points use this module and nothing writes a line around them: `logLine` (the program's
// own lines) and the HTTP server's logger (every `request.log` call). Both pass what they were given through
// `redactFields`: a field NAMED like personal data is replaced whole, and a phone number or an email address found
// inside any text is replaced where it stands, so what was typed into a field that was never meant to hold it is
// still kept out. An error is never written with its message: the words of a database error repeat the values
// of the statement that failed.
import { isIP } from 'node:net';
import { isAppError } from './errors.ts';

export const REDACTED = '[redacted]';

/** Field names whose value is a person's or a secret, compared without case, `_` and `-`. */
const SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'phone', 'phonenumber', 'mobile', 'whatsapp', 'tel', 'telephone',
  'shippingaddress', 'deliveryaddress', 'streetaddress', 'line1', 'line2', 'street', 'city', 'zip', 'postcode', 'notes', 'note',
  'customer', 'customername', 'shopper', 'shoppername', 'fullname', 'firstname', 'lastname', 'email', 'useremail',
  'body', 'payload', 'headers', 'cookie', 'cookies', 'setcookie', 'authorization', 'password', 'passwordhash', 'token', 'secret', 'apikey',
]);

const DEPTH_MAX = 6;
const ITEMS_MAX = 50;
const STRING_MAX = 2000;
const FRAMES_MAX = 12;

/** The digits of every script a visitor may type, as ASCII ones: a phone typed in Arabic-Indic digits is a phone. */
function asciiDigitsOf(text: string): string {
  return text.replace(/[\u0660-\u0669\u06F0-\u06F9]/gu, (digit) => String(((digit.codePointAt(0) ?? 0) - 0x660) % 0x90));
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;
const SECRET_TOKEN = /(?:arf_[0-9a-f]{16}_[A-Za-z0-9_-]+|whsec_[A-Za-z0-9_-]+)/gu;
const DATE = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?/gu;
const EMAIL = /[^\s@"'<>(),;:/\\]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gu;
/** Seven digits or more in a row, or groups of them with the separators people type in a number. */
const PHONE = /\+?\d(?:[\s().-]?\d){6,}/gu;
/** Pieces that look like a number and are not a person's: an id, a date. They are set aside while the text is read. */
const KEEP = /\uE000(\d+)\uE000/gu;

/** The text with every email masked to its domain and every phone-like run replaced. */
export function scrubText(text: string): string {
  const kept: string[] = [];
  const hold = (piece: string): string => `\uE000${String(kept.push(piece) - 1)}\uE000`;
  // API keys and webhook signing secrets (spec 18.12) are never written, whatever field they turn up in.
  const withoutIds = asciiDigitsOf(text.slice(0, STRING_MAX)).replace(SECRET_TOKEN, REDACTED).replace(UUID, hold).replace(DATE, hold);
  const scrubbed = withoutIds.replace(EMAIL, (mail) => `***@${mail.slice(mail.lastIndexOf('@') + 1)}`).replace(PHONE, '[phone]');
  return scrubbed.replace(KEEP, (_whole, index: string) => kept[Number(index)] ?? '');
}

function sensitive(key: string): boolean {
  return SENSITIVE_KEYS.has(key.toLowerCase().replace(/[_-]/gu, ''));
}

const SAFE_CODE = /^[A-Za-z0-9_.:-]{1,64}$/u;

/** An error as a line may carry it: what it is and where it came from, never what it says. */
export interface SafeError {
  readonly [field: string]: unknown;
  readonly type: string;
  /** What stands where a message would: the error's code when it has a safe one, else its name. */
  readonly message: string;
  /** The frames only (file and line), no first line: that line is the message. */
  readonly stack: string;
}

export function safeError(error: unknown): SafeError {
  if (!(error instanceof Error)) return { type: typeof error, message: typeof error, stack: '' };
  const extra: Record<string, unknown> = {};
  const code: unknown = isAppError(error) ? error.code : Reflect.get(error, 'code');
  const safeCode = typeof code === 'string' && SAFE_CODE.test(code) ? code : undefined;
  if (safeCode !== undefined) extra['code'] = safeCode;
  if (isAppError(error)) extra['kind'] = error.kind;
  const status: unknown = Reflect.get(error, 'statusCode');
  if (typeof status === 'number') extra['status'] = status;
  // A database error's constraint and table say what failed; its `detail` repeats the values and is dropped.
  for (const name of ['constraint', 'table', 'routine']) {
    const value: unknown = Reflect.get(error, name);
    if (typeof value === 'string' && SAFE_CODE.test(value)) extra[name] = value;
  }
  const frames = (error.stack ?? '').split('\n').map((line) => line.trim()).filter((line) => line.startsWith('at ')).slice(0, FRAMES_MAX);
  return { ...extra, type: error.name, message: safeCode ?? error.name, stack: frames.join('\n') };
}

function isPlain(value: object): value is Record<string, unknown> {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function redactValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Error) return safeError(value);
  if (typeof value !== 'object' || value === null) return typeof value === 'function' || typeof value === 'symbol' ? undefined : value;
  if (depth >= DEPTH_MAX) return REDACTED;
  if (Array.isArray(value)) return value.slice(0, ITEMS_MAX).map((item: unknown) => redactValue(item, depth + 1));
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? REDACTED : value.toISOString();
  // Only plain data is read: a buffer, a socket or a request object is named by its kind and nothing else.
  return isPlain(value) ? redactFields(value, depth + 1) : `[${value.constructor.name}]`;
}

/** The fields of a log line with the personal ones replaced. */
export function redactFields(fields: Readonly<Record<string, unknown>>, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'address' && typeof value === 'string' && isIP(value) !== 0) out[key] = value;
    else if (sensitive(key) || key === 'address') out[key] = REDACTED;
    else if (key === 'err' || key === 'error') out[key] = value instanceof Error ? safeError(value) : redactValue(value, depth);
    else out[key] = redactValue(value, depth);
  }
  return out;
}
