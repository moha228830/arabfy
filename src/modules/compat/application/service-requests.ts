// «اطلب موقعك» and the other services the page sells (nobel's `serviceRequests.ts`,
// `serviceUploads.ts`): a request is a phone number and what is wanted, kept for
// the team to read, with a status the person who asked can see. A visitor with no
// session may ask; with one, the request is the account's, and only that account
// (and a platform admin, in m7) reads it back.
import type { Principal } from '../../../kernel/actor.ts';
import { createHash } from 'node:crypto';
import * as words from '../domain/start-messages.ts';
import { bodyOf, stringField } from './input.ts';
import { Refusal } from './refusal.ts';
import type { ServiceRequestRow, StartContext, StoredUpload, UploadKind } from './start-ports.ts';

export const SERVICE_KINDS = ['quote', 'support', 'publish-app', 'private-server', 'consultation', 'build'] as const;
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;
export const MAX_VOICE_BYTES = 6 * 1024 * 1024;
const MAX_REQUESTS_PER_HOUR = 5;
const MAX_UPLOADS_PER_HOUR = 20;
const HOUR_MS = 3_600_000;
const REPEAT_WINDOW_MS = 600_000;
const MAX_NEED = 1200;
const MIN_NEED = 8;
const MAX_NAME = 80;
/** Control characters other than tab, newline and carriage return. */
const CONTROL = /(?![\t\n\r])\p{Cc}/gu;

/** What the person who asked reads back: nobel's `shownToOwner`, the source and the account left out. */
export interface ShownRequest {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly phone: string;
  readonly name?: string;
  readonly need: string;
  readonly logo?: StoredUpload;
  readonly voice?: StoredUpload;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export function shown(row: ServiceRequestRow): ShownRequest {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    phone: row.phone,
    ...(row.name === undefined ? {} : { name: row.name }),
    need: row.need,
    ...(row.logo === undefined ? {} : { logo: row.logo }),
    ...(row.voice === undefined ? {} : { voice: row.voice }),
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

/** A phone number, or nothing: 7 to 15 digits, a leading `+` kept, every separator dropped. */
export function normalizePhone(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 32 || !/^\+?[\d\s().-]+$/u.test(trimmed)) return undefined;
  const digits = trimmed.replaceAll(/\D/gu, '');
  if (digits.length < 7 || digits.length > 15) return undefined;
  return `${trimmed.startsWith('+') ? '+' : ''}${digits}`;
}

function cleaned(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replaceAll(CONTROL, '').trim();
  return text === '' ? undefined : text.slice(0, max);
}

/** The key of one asker: the account, or a salted hash of the address (never the address itself). */
export function sourceOf(ctx: StartContext, principal: Principal | undefined, ip: string): string {
  const who = principal === undefined ? `ip:${ip}` : `u:${principal.id}`;
  return createHash('sha256').update(`${ctx.sourceSalt}:${who}`).digest('hex').slice(0, 16);
}

/** The principal a bearer token names, or undefined: a request is open to a visitor, a wrong token does not close it. */
export async function whoAsked(ctx: StartContext, token: string | undefined): Promise<Principal | undefined> {
  if (token === undefined) return undefined;
  return ctx.authenticator.authenticate(token).catch(() => undefined);
}

function slow(seconds: number, message: string): Refusal {
  return new Refusal(429, message, seconds);
}

export async function submitRequest(
  ctx: StartContext,
  principal: Principal | undefined,
  ip: string,
  raw: unknown,
): Promise<{ request: ShownRequest | { status: 'pending' } }> {
  const body = bodyOf(raw);
  // A field no person sees and a bot fills: answered as if it worked, and nothing is kept.
  if ((stringField(body, 'website') ?? '').trim() !== '') return { request: { status: 'pending' } };
  const kind = SERVICE_KINDS.find((one) => one === body['kind']);
  if (kind === undefined) throw new Refusal(400, words.SERVICE_KIND_UNKNOWN);
  const phone = normalizePhone(body['phone']);
  if (phone === undefined) throw new Refusal(400, words.SERVICE_PHONE);
  const need = cleaned(body['need'], MAX_NEED);
  if (need === undefined || need.length < MIN_NEED) throw new Refusal(400, words.SERVICE_NEED);
  const name = cleaned(body['name'], MAX_NAME);
  const source = sourceOf(ctx, principal, ip);
  const now = ctx.clock.now();

  const repeat = await ctx.requests.findRepeat(source, kind, phone, need, new Date(now.getTime() - REPEAT_WINDOW_MS));
  if (repeat !== undefined) return { request: shown(repeat) };
  const wait = ctx.hits.hit(`request:${source}`, MAX_REQUESTS_PER_HOUR, HOUR_MS);
  if (wait !== undefined) throw slow(wait, words.SERVICE_TOO_MANY);

  // The files a `build` request names, found by id and kind among the unclaimed: an id the store does not hold is dropped.
  const logo = kind === 'build' ? await found(ctx, body['logo'], 'logo') : undefined;
  const voice = kind === 'build' ? await found(ctx, body['voice'], 'voice') : undefined;
  const row: ServiceRequestRow = {
    id: ctx.newId(),
    kind,
    status: 'pending',
    accountId: principal?.id,
    source,
    name,
    phone,
    need,
    logo,
    voice,
    createdAt: now,
    updatedAt: now,
  };
  await ctx.requests.insert(row);
  return { request: shown(row) };
}

async function found(ctx: StartContext, id: unknown, kind: UploadKind): Promise<StoredUpload | undefined> {
  return typeof id === 'string' ? ctx.requests.findFreeUpload(id, kind) : undefined;
}

export async function myRequests(ctx: StartContext, principal: Principal): Promise<{ requests: ShownRequest[] }> {
  return { requests: (await ctx.requests.listForAccount(principal.id)).map(shown) };
}

function starts(bytes: Uint8Array, ...signature: number[]): boolean {
  return signature.length <= bytes.length && signature.every((byte, at) => bytes[at] === byte);
}

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
  for (let at = 0; at < text.length; at += 1) if (bytes[offset + at] !== text.charCodeAt(at)) return false;
  return true;
}

/** What the bytes are, for the kind they were sent as; undefined when they are not that. */
export function uploadType(kind: UploadKind, bytes: Uint8Array): string | undefined {
  if (kind === 'logo') {
    if (starts(bytes, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
    if (starts(bytes, 0xff, 0xd8, 0xff)) return 'image/jpeg';
    if (starts(bytes, 0x52, 0x49, 0x46, 0x46) && ascii(bytes, 8, 'WEBP')) return 'image/webp';
    return undefined;
  }
  if (starts(bytes, 0x1a, 0x45, 0xdf, 0xa3)) return 'audio/webm';
  if (ascii(bytes, 0, 'OggS')) return 'audio/ogg';
  if (ascii(bytes, 4, 'ftyp')) return 'audio/mp4';
  return undefined;
}

export async function receiveUpload(
  ctx: StartContext,
  principal: Principal | undefined,
  ip: string,
  rawKind: unknown,
  bytes: unknown,
): Promise<{ upload: { id: string } }> {
  const kind = rawKind === 'logo' || rawKind === 'voice' ? rawKind : undefined;
  if (kind === undefined) throw new Refusal(400, words.UPLOAD_KIND);
  const source = sourceOf(ctx, principal, ip);
  const wait = ctx.hits.hit(`upload:${source}`, MAX_UPLOADS_PER_HOUR, HOUR_MS);
  if (wait !== undefined) throw slow(wait, words.PAGE_TOO_MANY);
  const big = new Refusal(413, kind === 'logo' ? words.UPLOAD_LOGO_BIG : words.UPLOAD_VOICE_BIG);
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > (kind === 'logo' ? MAX_LOGO_BYTES : MAX_VOICE_BYTES)) throw big;
  const mediaType = uploadType(kind, bytes);
  if (mediaType === undefined) throw new Refusal(400, kind === 'logo' ? words.UPLOAD_LOGO_TYPE : words.UPLOAD_VOICE_TYPE);
  const id = ctx.newId();
  await ctx.requests.putUpload({ id, kind, mediaType, bytes, accountId: principal?.id, source, at: ctx.clock.now() });
  return { upload: { id } };
}
