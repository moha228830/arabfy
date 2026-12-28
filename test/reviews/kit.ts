// What the review tests stand on: the checkout pages' real shop and orders, the composed reviews of the program, a real
// media service on a temporary folder, and the mail it would send kept in a list.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import sharp from 'sharp';
import { composeEngagement, type EngagementComposition } from '../../src/compose/engagement.ts';
import { composePayments } from '../../src/compose/payments.ts';
import type { OrderExtras } from '../../src/modules/checkout/http/tracking-routes.ts';
import type { PaymentsService } from '../../src/modules/payments/index.ts';
import { createFakeCardProvider, type FakeCardProvider } from '../../src/modules/payments/infra/fake-card-provider.ts';
import { createHttpMailPost, type MailPost } from '../../src/kernel/mail/http-mail.ts';
import { createMediaService, type MediaService } from '../../src/modules/media/index.ts';
import { createDiskBlobStore } from '../../src/modules/media/infra/disk-blob-store.ts';
import { createDiskDerivatives } from '../../src/modules/media/infra/disk-derivatives.ts';
import { createPostgresMedia } from '../../src/modules/media/infra/postgres-media.ts';
import { createSharpImages } from '../../src/modules/media/infra/sharp-images.ts';
import { CHECKOUT_HOST, CHECKOUT_ORIGIN, URLS, formFor, keyOf, startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';
import { freshIp } from '../orders/kit.ts';
import { storefrontOf } from '../../src/compose/feature.ts';

export { CHECKOUT_HOST, CHECKOUT_ORIGIN, type Shop };

export interface Bought {
  readonly orderId: string;
  readonly lineId: string;
}

export interface SentForm {
  readonly line: string;
  readonly rating?: string;
  readonly title?: string;
  readonly body?: string;
  readonly nameMode?: 'name' | 'verified';
  readonly photos?: readonly { readonly name: string; readonly type: string; readonly bytes: Uint8Array }[];
}

export interface ReviewsKit {
  readonly pages: Pages;
  readonly m27b: EngagementComposition;
  readonly media: MediaService;
  /** Every mail the provider was given, in order; `status` is what it answers next (the default 200). */
  readonly mails: MailPost[];
  readonly provider: { status: number; delayMs: number };
  query<T extends object>(text: string, values?: readonly unknown[]): Promise<T[]>;
  /** A cash order of the shop's product, placed through the checkout pages. */
  buy(shop: Shop, overrides?: Readonly<Record<string, string>>): Promise<Bought>;
  /** Checks out the cart of `token` on the checkout page. */
  readonly payments: PaymentsService;
  /** The card provider of tests: it signs the notification that a payment arrived. */
  readonly card: FakeCardProvider;
  place(shop: Shop, token: string, overrides?: Readonly<Record<string, string>>): Promise<Bought>;
  deliver(shop: Shop, orderId: string): Promise<void>;
  /** The path of a delivered order's review page. */
  linkPath(shop: Shop, orderId: string): Promise<string>;
  get(path: string): Promise<LightMyRequestResponse>;
  /** A urlencoded post, as a mail provider's one click sends it. */
  postRaw(path: string, body: string): Promise<LightMyRequestResponse>;
  send(path: string, form: SentForm, headers?: Readonly<Record<string, string>>): Promise<LightMyRequestResponse>;
  close(): Promise<void>;
}

export const picture = (red = 200): Promise<Uint8Array> => sharp({ create: { width: 40, height: 30, channels: 3, background: { r: red, g: 10, b: 10 } } }).jpeg().withExif({ IFD0: { Copyright: 'secret-place' } }).toBuffer();

const nothingExtra: OrderExtras = () => Promise.resolve('');

export async function startReviews(): Promise<ReviewsKit> {
  // The order's page asks what is composed below, after the pages themselves.
  let composed: OrderExtras = nothingExtra;
  const pages = await startPages({ orderExtras: (visit) => composed(visit) });
  const td = pages.rig.catalog.stores.td;
  const clock = pages.rig.clock;
  const dir = await mkdtemp(join(tmpdir(), 'arabfy-reviews-'));
  const media = createMediaService({ repository: createPostgresMedia(td.db), blobs: createDiskBlobStore(dir), derivatives: createDiskDerivatives(join(dir, 'derived')), images: createSharpImages(), clock });
  const mails: MailPost[] = [];
  const provider = { status: 200, delayMs: 0 };
  // The program's own mail transport over a stand-in provider, so a refusal is classified exactly as it is in production.
  const mail = createHttpMailPost({
    url: 'http://mail.invalid/send',
    key: 'test-key',
    from: 'shop@example.com',
    fetchImpl: async (_url, init) => {
      if (provider.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, provider.delayMs));
      if (provider.status === 200 && typeof init?.body === 'string') {
        const sent: MailPost = JSON.parse(init.body);
        mails.push(sent);
      }
      return new Response('', { status: provider.status });
    },
  });
  const card = createFakeCardProvider();
  const { payments } = composePayments({ db: td.db, checkoutHold: pages.rig.hold, clock, gateways: [card] });
  const m27b = composeEngagement({ db: td.db, clock, urls: URLS, media: () => media, mail: { send: mail }, payments, emailOf: () => Promise.resolve('owner@example.com') });
  composed = async (visit) => (await Promise.all(storefrontOf(m27b.features).map((part) => part.orderSection?.(visit) ?? Promise.resolve('')))).join('');
  const app: FastifyInstance = Fastify({ logger: false });
  for (const plugin of storefrontOf(m27b.features).flatMap((part) => part.checkoutHost ?? [])) await app.register(plugin);
  await app.ready();

  const query = async <T extends object>(text: string, values: readonly unknown[] = []): Promise<T[]> => (await td.admin.query<T>(text, [...values])).rows;
  async function place(shop: Shop, token: string, overrides: Readonly<Record<string, string>> = {}): Promise<Bought> {
    const path = await pages.checkout(shop, token);
    const key = keyOf((await pages.get(CHECKOUT_HOST, path)).body);
    const reply = await pages.post(CHECKOUT_HOST, path, formFor(shop, key, overrides));
    if (reply.statusCode !== 303) throw new Error(`no order: ${reply.statusCode}`);
    const [row] = await query<{ order_id: string; line_id: string }>('SELECT o.id AS order_id, l.id AS line_id FROM orders o JOIN order_lines l ON l.order_id = o.id WHERE o.store_id = $1 ORDER BY o.number DESC LIMIT 1', [shop.storeId]);
    if (row === undefined) throw new Error('no order');
    return { orderId: row.order_id, lineId: row.line_id };
  }

  return {
    pages,
    m27b,
    media,
    mails,
    provider,
    query,
    payments,
    card,
    place,
    buy: async (shop, overrides = {}) => place(shop, await pages.cart(shop), overrides),
    async deliver(shop, orderId) {
      for (const action of ['confirm', 'ship', 'deliver'] as const) await pages.orders.perform(shop.owner, orderId, { action });
    },
    async linkPath(shop, orderId) {
      const link = await m27b.reviews.linkFor(shop.storeId, shop.subdomain, orderId);
      if (link === undefined) throw new Error('no link');
      return link.slice(CHECKOUT_ORIGIN.length);
    },
    get: (path) => app.inject({ method: 'GET', url: path, headers: { host: CHECKOUT_HOST, 'accept-language': 'en' }, remoteAddress: freshIp() }),
    postRaw: (path, body) => app.inject({ method: 'POST', url: path, headers: { host: CHECKOUT_HOST, 'content-type': 'application/x-www-form-urlencoded' }, payload: body, remoteAddress: freshIp() }),
    async send(path, form, headers = {}) {
      const data = new FormData();
      data.set('line', form.line);
      data.set('rating', form.rating ?? '5');
      data.set('title', form.title ?? '');
      data.set('body', form.body ?? '');
      data.set('name_mode', form.nameMode ?? 'name');
      for (const photo of form.photos ?? []) data.append('photo', new Blob([new Uint8Array(photo.bytes)], { type: photo.type }), photo.name);
      const encoded = new Response(data);
      return app.inject({ method: 'POST', url: path, headers: { host: CHECKOUT_HOST, 'accept-language': 'en', 'content-type': encoded.headers.get('content-type') ?? '', ...headers }, payload: Buffer.from(await encoded.arrayBuffer()), remoteAddress: freshIp() });
    },
    async close() {
      await app.close();
      await pages.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export const newId = randomUUID;
