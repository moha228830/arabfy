// The store forms of spec 9.5: `contact` and `newsletter`. The theme draws the
// form; the engine receives it. What a theme may send is fixed here, so a form
// field naming a recipient is not a thing: the mail goes to the store's own
// address and to no other. Pure.
import { AppError } from '../../../kernel/errors.ts';

export const FORM_KINDS = ['contact', 'newsletter'] as const;
export type FormKind = (typeof FORM_KINDS)[number];

export function isFormKind(value: string): value is FormKind {
  return FORM_KINDS.some((k) => k === value);
}

/** The hidden decoy field. A person never sees it, so a form that arrives with it filled came from a program. */
export const HONEYPOT_FIELD = 'website_url';

export const FORM_LIMITS = {
  name: 100,
  email: 254,
  phone: 40,
  message: 5000,
  /** At most this many requests from one address in a window, and from all addresses to one store. */
  perIp: 5,
  perStore: 100,
  ipWindowMs: 10 * 60 * 1000,
  storeWindowMs: 60 * 60 * 1000,
} as const;

export interface Submission {
  readonly kind: FormKind;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly message: string;
}

const EMAIL = /^[^\s@,;<>()[\]\\"]+@[^\s@,;<>()[\]\\"]+\.[^\s@,;<>()[\]\\"]+$/u;
const TAB = 9;
const NEWLINE = 10;
const DELETE = 127;

/**
 * The value without control characters: a line break in a name or an address
 * would let it reach a mail header as a second header. A message keeps its
 * line breaks and tabs.
 */
function clean(value: string | undefined, keepLines = false): string {
  let out = '';
  for (const char of value ?? '') {
    const code = char.codePointAt(0) ?? 0;
    const control = code < 32 || code === DELETE;
    if (control && !(keepLines && (code === TAB || code === NEWLINE))) continue;
    out += char;
  }
  return out.trim();
}

function field(name: string, reason: string): AppError {
  return new AppError('invalid', 'form.field_invalid', { details: { field: name, reason } });
}

/** A form filled in the decoy is refused whole, before anything else is looked at. */
export function isHoneypotFilled(fields: Readonly<Record<string, string>>): boolean {
  return clean(fields[HONEYPOT_FIELD]) !== '';
}

/**
 * The submission of a posted form. Only the fields below are read: any other
 * (`to`, `cc`, `recipient`...) is ignored, which is how the recipient stays the
 * store's own.
 */
export function parseSubmission(kind: FormKind, fields: Readonly<Record<string, string>>): Submission {
  const read = (key: string, keepLines = false): string => clean(Object.hasOwn(fields, key) ? fields[key] : undefined, keepLines);
  const name = read('name');
  const email = read('email');
  const phone = read('phone');
  // A theme's textarea is `body` in Shopify themes; both are the message.
  const message = read('message', true) || read('body', true);
  if (name.length > FORM_LIMITS.name) throw field('name', 'too_long');
  if (phone.length > FORM_LIMITS.phone) throw field('phone', 'too_long');
  if (message.length > FORM_LIMITS.message) throw field('message', 'too_long');
  if (email.length > FORM_LIMITS.email || (email !== '' && !EMAIL.test(email))) throw field('email', 'not_an_email');
  if (kind === 'newsletter' && email === '') throw field('email', 'required');
  if (kind === 'contact' && message === '') throw field('message', 'required');
  return { kind, name, email, phone, message: kind === 'newsletter' ? '' : message };
}

/** The start of the fixed window a moment falls in. */
export function windowStart(at: Date, windowMs: number): Date {
  return new Date(Math.floor(at.getTime() / windowMs) * windowMs);
}
