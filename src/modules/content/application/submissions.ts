// Store forms (spec 9.5, CNT-4). The visitor's side, `submitForm`, takes no
// actor: it is the store's public door, so it is the one place that decides what
// a stranger may do. In this order:
//   1. a form with the decoy field filled is refused, and nothing is looked up;
//   2. the host must be a store the engine serves;
//   3. the visitor's address and the store are counted in fixed windows, and a
//      count over its limit is refused (the count is kept: a refused request is
//      still a request);
//   4. the fields are read, and only the fields the engine knows;
//   5. the message is saved, then mailed to the store's own address, which is
//      read from the store and never from the form. A mail that fails leaves the
//      message saved and marked.
// The merchant's side lists and deletes what arrived.
import { createHash } from 'node:crypto';
import type { Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isHoneypotFilled, parseSubmission, windowStart, type FormKind, type Submission } from '../domain/forms.ts';
import { guard, type ContentContext } from './context.ts';
import type { MailStatus, SubmissionRecord } from './ports.ts';

export interface FormRequest {
  /** The store's subdomain, from the Host header. */
  readonly subdomain: string;
  readonly kind: FormKind;
  /** The visitor's address, as the server saw it. */
  readonly ip: string;
  /** What the form posted, one string per field. */
  readonly fields: Readonly<Record<string, string>>;
}

export interface SubmissionAccepted {
  readonly id: string;
  readonly mail: MailStatus;
}

function hashOf(storeId: string, ip: string): string {
  return createHash('sha256').update(`${storeId}:${ip}`).digest('hex');
}

const SERVED: ReadonlySet<string> = new Set(['active', 'pending_review']);

export async function submitForm(ctx: ContentContext, request: FormRequest): Promise<SubmissionAccepted> {
  if (isHoneypotFilled(request.fields)) throw new AppError('invalid', 'form.rejected');

  const store = await ctx.stores.resolve(request.subdomain);
  if (store === undefined || !SERVED.has(store.status)) throw new AppError('not_found', 'store.not_found');

  const now = ctx.clock.now();
  const ipHash = hashOf(store.id, request.ip);
  const withinLimit = await ctx.repository.inStore(store.id, async (tx) => {
    const fromIp = await tx.countHit('ip', ipHash, windowStart(now, ctx.rate.ipWindowMs));
    if (fromIp > ctx.rate.perIp) return false;
    return (await tx.countHit('store', '', windowStart(now, ctx.rate.storeWindowMs))) <= ctx.rate.perStore;
  });
  if (!withinLimit) throw new AppError('limit', 'form.rate_limited', { details: { retryAfterSeconds: Math.ceil(ctx.rate.ipWindowMs / 1000) } });

  const submission = parseSubmission(request.kind, request.fields);
  const id = ctx.newId();
  const contact = await ctx.repository.inStore(store.id, async (tx) => {
    await tx.insertSubmission({ ...submission, id, ipHash, at: now });
    return tx.storeContact();
  });

  const mail = await notify(ctx, contact, submission);
  await ctx.repository.inStore(store.id, (tx) => tx.setMailStatus(id, mail));
  return { id, mail };
}

async function notify(ctx: ContentContext, contact: { readonly email: string | undefined; readonly name: string }, submission: Submission): Promise<MailStatus> {
  if (contact.email === undefined) return 'no_recipient';
  try {
    await ctx.mailer.send({ to: contact.email, storeName: contact.name, submission });
    return 'sent';
  } catch {
    return 'failed';
  }
}

export interface SubmissionPage {
  readonly items: readonly SubmissionRecord[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export async function listSubmissions(ctx: ContentContext, actor: Actor | undefined, query: { readonly page?: number | undefined; readonly pageSize?: number | undefined }): Promise<SubmissionPage> {
  const who = guard(actor, 'read_content');
  const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 100);
  const page = Math.max(query.page ?? 1, 1);
  const found = await ctx.repository.inStore(who.storeId, (tx) => tx.submissions({ limit: pageSize, offset: (page - 1) * pageSize }));
  return { ...found, page, pageSize };
}

export async function deleteSubmission(ctx: ContentContext, actor: Actor | undefined, id: string): Promise<void> {
  const who = guard(actor, 'write_content');
  const removed = await ctx.repository.inStore(who.storeId, (tx) => tx.deleteSubmission(id));
  if (!removed) throw new AppError('not_found', 'content.submission_not_found');
}
