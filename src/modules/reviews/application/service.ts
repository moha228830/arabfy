// The review use cases (spec 18.15, REV): the merchant's moderation (scope `read_marketing` / `write_marketing`) and the
// buyer's side, which holds no account: the signed link of a delivered order is all it shows.
import { randomBytes } from 'node:crypto';
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import { PHOTOS_MAX, REPLY_MAX, REVIEW_LINK_DAYS, SUBMISSIONS_MAX, authorName, cleanReview, cleanWords, signLink, signatureHolds, statusOf, type NameMode, type ReviewStatus } from '../domain/review.ts';
import type { OwnReview, ReviewableLine, ReviewPhotos, ReviewRow, ReviewSettings, ReviewStore, ReviewsRepository, ReviewsTx, StoredPhoto } from './ports.ts';

export interface ReviewsDeps {
  readonly repository: ReviewsRepository;
  readonly photos: ReviewPhotos;
  readonly clock?: Clock | undefined;
  /** The address of a store's checkout host, e.g. https://checkout.example. */
  readonly linkOrigin: string;
}

export interface LinkAddress {
  readonly subdomain: string;
  readonly orderId: string;
  readonly signature: string;
}

export interface ReviewPage {
  readonly store: ReviewStore;
  readonly lines: readonly (ReviewableLine & { readonly review: OwnReview | undefined })[];
}

export interface Submission extends LinkAddress {
  readonly lineId: string;
  readonly rating: unknown;
  readonly title: string;
  readonly body: string;
  readonly nameMode: NameMode;
  readonly files: readonly { readonly filename: string; readonly contentType: string; readonly bytes: Uint8Array }[];
}

export interface ReviewsService {
  list(actor: Actor | undefined, filter: { readonly status?: ReviewStatus | undefined; readonly page?: number | undefined }): Promise<{ readonly items: readonly ReviewRow[]; readonly total: number; readonly pageSize: number }>;
  settings(actor: Actor | undefined): Promise<ReviewSettings>;
  saveSettings(actor: Actor | undefined, settings: ReviewSettings): Promise<ReviewSettings>;
  approve(actor: Actor | undefined, id: string): Promise<void>;
  hide(actor: Actor | undefined, id: string): Promise<void>;
  remove(actor: Actor | undefined, id: string): Promise<void>;
  reply(actor: Actor | undefined, id: string, text: string): Promise<void>;
  /** The review page of a link; every bad link (unknown, forged, expired, used up) is the same `not_found`. */
  open(link: LinkAddress): Promise<ReviewPage>;
  submit(submission: Submission): Promise<{ readonly status: ReviewStatus }>;
  /** The link to show on the status page of a delivered order; undefined for any other order. */
  linkFor(storeId: string, subdomain: string, orderId: string): Promise<string | undefined>;
  /** The same for the order of a tracking link, which is what the order's own page knows. */
  linkForVisit(subdomain: string, token: string): Promise<string | undefined>;
}

export const PAGE_SIZE = 25;
// The page draws its fields with these limits.
export { BODY_MAX, PHOTOS_MAX, TITLE_MAX } from '../domain/review.ts';
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const badLink = (): AppError => new AppError('not_found', 'reviews.link_invalid');

export const linkAddress = (origin: string, subdomain: string, orderId: string, signature: string): string => `${origin}/r/${subdomain}/${orderId}/${signature}`;

/** The order's link, made on first need, as an address. Shared with the invitation job. */
export async function ensureAddress(tx: ReviewsTx, origin: string, subdomain: string, orderId: string, at: Date): Promise<string> {
  const link = await tx.ensureLink(orderId, randomBytes(32).toString('base64url'), new Date(at.getTime() + REVIEW_LINK_DAYS * DAY_MS), at);
  return linkAddress(origin, subdomain, orderId, signLink(link.secret, orderId, link.expiresAt));
}

function known(id: string): string {
  if (!UUID.test(id)) throw new AppError('not_found', 'reviews.not_found');
  return id.toLowerCase();
}

/** The link held up against its row, inside the store's transaction. The submission cap is for posts, not for reading. */
async function linkedOrder(tx: ReviewsTx, link: LinkAddress, at: Date, submitting = false): Promise<NonNullable<Awaited<ReturnType<ReviewsTx['orderFacts']>>>> {
  const row = await tx.link(link.orderId);
  if (row === undefined || row.expiresAt.getTime() <= at.getTime() || !signatureHolds(row.secret, link.orderId, row.expiresAt, link.signature)) throw badLink();
  if (submitting && row.submissions >= SUBMISSIONS_MAX) throw badLink();
  const facts = await tx.orderFacts(link.orderId);
  if (facts === undefined || !facts.delivered) throw badLink();
  return facts;
}

export function createReviewsService(deps: ReviewsDeps): ReviewsService {
  const { repository, photos, linkOrigin } = deps;
  const clock = deps.clock ?? systemClock;

  function asActor<T>(actor: Actor | undefined, scope: Scope, fn: (tx: ReviewsTx, at: Date) => Promise<T>): Promise<T> {
    const allowed = requireScope(actor, actor?.storeId ?? '', scope);
    return repository.inStore(allowed.storeId, (tx) => fn(tx, clock.now()));
  }

  const moderate = (actor: Actor | undefined, id: string, status: 'approved' | 'hidden'): Promise<void> =>
    asActor(actor, 'write_marketing', async (tx, at) => {
      if (!(await tx.setStatus(known(id), status, at))) throw new AppError('not_found', 'reviews.not_found');
    });

  async function storeOf(link: LinkAddress): Promise<ReviewStore> {
    const store = UUID.test(link.orderId) ? await repository.storeOf(link.subdomain) : undefined;
    if (store === undefined) throw badLink();
    return store;
  }

  const linkFor = (storeId: string, subdomain: string, orderId: string): Promise<string | undefined> =>
    repository.inStore(storeId, async (tx) => ((await tx.orderFacts(orderId))?.delivered === true ? ensureAddress(tx, linkOrigin, subdomain, orderId, clock.now()) : undefined));

  return {
    list: (actor, filter) =>
      asActor(actor, 'read_marketing', async (tx) => {
        const page = Math.max(1, Math.trunc(filter.page ?? 1));
        return { ...(await tx.list({ status: filter.status, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })), pageSize: PAGE_SIZE };
      }),
    settings: (actor) => asActor(actor, 'read_marketing', (tx) => tx.settings()),
    saveSettings: (actor, input) =>
      asActor(actor, 'write_marketing', async (tx, at) => {
        const settings = { publishMode: input.publishMode, invites: input.invites, blockedWords: cleanWords(input.blockedWords) };
        await tx.saveSettings(settings, at);
        return settings;
      }),
    approve: (actor, id) => moderate(actor, id, 'approved'),
    hide: (actor, id) => moderate(actor, id, 'hidden'),
    remove: (actor, id) =>
      asActor(actor, 'write_marketing', async (tx, at) => {
        if (!(await tx.remove(known(id), at))) throw new AppError('not_found', 'reviews.not_found');
      }),
    reply: (actor, id, text) =>
      asActor(actor, 'write_marketing', async (tx, at) => {
        const reply = text.trim();
        if (reply === '' || reply.length > REPLY_MAX) throw new AppError('invalid', 'reviews.reply_invalid');
        const done = await tx.reply(known(id), reply, at);
        if (done === 'missing') throw new AppError('not_found', 'reviews.not_found');
        if (done === 'already') throw new AppError('conflict', 'reviews.reply_once');
      }),

    async open(link) {
      const store = await storeOf(link);
      return repository.inStore(store.id, async (tx) => {
        const facts = await linkedOrder(tx, link, clock.now());
        const own = await tx.ownReviews(link.orderId);
        return { store, lines: facts.lines.map((line) => ({ ...line, review: own.find((r) => r.lineId === line.lineId) })) };
      });
    },

    async submit(submission) {
      const store = await storeOf(submission);
      const text = cleanReview(submission);
      if (submission.files.length > PHOTOS_MAX) throw new AppError('invalid', 'reviews.too_many_photos');
      // The link is judged, and the try counted, before any file is read or kept.
      const { line, author, before } = await repository.inStore(store.id, async (tx) => {
        const facts = await linkedOrder(tx, submission, clock.now(), true);
        const found = facts.lines.find((l) => l.lineId === submission.lineId);
        if (found === undefined) throw badLink();
        const existing = (await tx.ownReviews(submission.orderId)).find((r) => r.lineId === found.lineId);
        if (existing !== undefined && (existing.status === 'hidden' || existing.status === 'deleted')) throw new AppError('conflict', 'reviews.closed');
        await tx.countSubmission(submission.orderId);
        return { line: found, author: authorName(facts.name, submission.nameMode), before: existing };
      });
      const kept: StoredPhoto[] = [];
      for (const file of submission.files) kept.push(await photos.keep(store.id, file));
      const status = await repository.inStore(store.id, async (tx) => {
        const settings = await tx.settings();
        const decided = statusOf(text, settings.publishMode, settings.blockedWords);
        await tx.saveReview({ id: before?.id ?? newId(), orderId: submission.orderId, lineId: line.lineId, productId: line.productId, ...text, author, status: decided, photos: kept.length === 0 ? undefined : kept, at: clock.now() });
        return decided;
      });
      return { status };
    },

    linkFor,
    async linkForVisit(subdomain, token) {
      const store = await repository.storeOf(subdomain);
      if (store === undefined) return undefined;
      const orderId = await repository.inStore(store.id, (tx) => tx.orderIdOfToken(token));
      return orderId === undefined ? undefined : linkFor(store.id, store.subdomain, orderId);
    },
  };
}
