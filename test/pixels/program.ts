// The whole program with Meta replaced by the fake, and what a merchant does through the real routes to turn a pixel on.
import { z } from 'zod';
import { createPlansService } from '../../src/modules/plans/index.ts';
import { createPostgresPlans } from '../../src/modules/plans/infra/postgres-plans.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { graphFake, type GraphFake } from '../marketing/graph.ts';
import { bootProgram, type Answer, type Program, type Shop } from '../security/program-kit.ts';
import { admin as adminPrincipal } from '../stores/kit.ts';

export type { Answer, Program, Shop };

export const IDS = {
  meta_pixel: { pixel_id: '300000000000003' },
  tiktok_pixel: { pixel_code: 'C4ABCDEFGHIJKLMNOP12' },
  snap_pixel: { pixel_id: '11111111-2222-4333-8444-555555555555' },
  google_tag: { tag_id: 'G-ABC123DEF4' },
} as const;

export async function bootPixels(scheme: 'http' | 'https' = 'http'): Promise<{ program: Program; graph: GraphFake }> {
  const graph = graphFake();
  const program = await bootProgram({ scheme, appsFetch: graph.fetch, background: { appsMs: 40 } });
  return { program, graph };
}

/** A merchant of the shop, signed in, on the growth plan: asks the application listener as the panel does. */
export async function merchantOf(program: Program, shop: Shop): Promise<(method: string, path: string, body?: unknown) => Promise<Answer>> {
  await createPlansService({ repository: createPostgresPlans(program.td.db), clock: systemClock }).changePlan(adminPrincipal(), { accountId: shop.accountId, plan: 'growth' });
  const session = await program.services.identity.login({ email: shop.email, password: 'correct horse battery', ip: '10.9.9.9' });
  return (method, path, body) =>
    program.send({
      storefront: false,
      host: program.domains.platform,
      method,
      path: `/v1/stores/${shop.storeId}${path}`,
      headers: { authorization: `Bearer ${session.sessionToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

export async function enablePixel(call: Awaited<ReturnType<typeof merchantOf>>, app: keyof typeof IDS, fields: Readonly<Record<string, string>> = IDS[app]): Promise<void> {
  for (const [method, path, body] of [['POST', 'install', undefined], ['PUT', 'settings', { fields }], ['POST', 'enable', undefined]] as const) {
    const answer = await call(method, `/apps/${app}/${path}`, body);
    if (answer.status >= 300) throw new Error(`${app} ${path}: ${String(answer.status)} ${answer.body}`);
  }
}

/** The configuration the page hands the pixel script, or undefined when the page has none. */
export function configOf(html: string): Record<string, unknown> | undefined {
  const raw = /<script src="\/_px\/p\.js" defer data-cfg="([^"]*)"><\/script>/u.exec(html)?.[1];
  return raw === undefined ? undefined : z.record(z.string(), z.unknown()).parse(JSON.parse(raw.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')));
}

/** The address of the pixel frame a checkout-host page carries, or undefined when it has none. */
export function frameOf(html: string): URL | undefined {
  const raw = /<iframe src="([^"]*\/_px\/frame[^"]*)"/u.exec(html)?.[1];
  return raw === undefined ? undefined : new URL(raw.replaceAll('&amp;', '&'));
}

export const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
/** Made-up shopper data. */
export const TYPED = { name: 'Huda Nasser', phone: '0551234567', email: 'huda@example.com', city: 'Riyadh', line1: 'Olaya street 7' };

/** A real order through the checkout pages: the checkout page, the answer of the form and the thank-you page. */
export async function placeOrder(program: Program, shop: Shop): Promise<{ checkout: Answer; thanks: Answer; thanksPath: string; token: string }> {
  const onCheckout = (path: string, over: Partial<Parameters<Program['send']>[0]> = {}): Promise<Answer> => program.send({ host: `checkout.${program.domains.stores}`, path, ...over });
  const added = await program.send({ host: shop.host, method: 'POST', path: '/cart/add', body: `id=${shop.variantId}&quantity=1`, headers: FORM });
  const cart = /__Host-cart=([^;]+)/u.exec(String(added.headers['set-cookie']))?.[1] ?? '';
  const started = await program.send({ host: shop.host, method: 'POST', path: '/checkout', body: '', headers: { ...FORM, cookie: `__Host-cart=${cart}` } });
  const path = new URL(String(started.headers['location'])).pathname;
  const checkout = await onCheckout(path);
  const key = /name="idempotency_key" value="([^"]+)"/u.exec(checkout.body)?.[1] ?? '';
  const body = new URLSearchParams({ idempotency_key: key, name: TYPED.name, phone: TYPED.phone, email: TYPED.email, city: TYPED.city, line1: TYPED.line1, zone_id: shop.zoneId, payment_method: 'cod' }).toString();
  const placed = await onCheckout(path, { method: 'POST', body, headers: FORM });
  const thanksPath = new URL(String(placed.headers['location']), 'http://x').pathname;
  return { checkout, thanks: await onCheckout(thanksPath), thanksPath, token: thanksPath.split('/').at(-1) ?? '' };
}
