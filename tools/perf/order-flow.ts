// One shopper placing an order through the storefront: cart, checkout start, checkout page, form post. Shared by the
// m8 load test (app-load.ts) and the scale-out measurement (scale-out.ts); each request is timed under its own name.
import { randomUUID } from 'node:crypto';
import type http from 'node:http';
import { send, type Recorder } from './flows.ts';
import { PERF_HOST_HEADER } from './mix.ts';

export const CHECKOUT_HOST = 'checkout.stores.localhost';
export const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

export const form = (fields: Record<string, string>): string => new URLSearchParams(fields).toString();

export function cartCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first?.split(';')[0] ?? '';
}

/** Every shopper has an address and a phone of their own, so the per-address order cap is not what is measured. */
export function fresh(n: number): { ip: string; phone: string } {
  return { ip: `10.${String(Math.floor(n / 65_536) % 256)}.${String(Math.floor(n / 256) % 256)}.${String(n % 256)}`, phone: `+97455${String(n % 1_000_000).padStart(6, '0')}` };
}

export interface OrderTarget {
  readonly port: number;
  readonly zoneId: string;
  readonly variants: readonly string[];
}

export async function placeOrder(agent: http.Agent, server: OrderTarget, n: number, recorder: Recorder): Promise<boolean> {
  const store = { host: '127.0.0.1', port: server.port, hostHeader: PERF_HOST_HEADER };
  const shopper = fresh(n);
  const added = await send(agent, { ...store, method: 'POST', path: '/cart/add', headers: { ...FORM, accept: 'application/json', 'x-forwarded-for': shopper.ip }, body: form({ id: server.variants[n % server.variants.length] ?? '', quantity: '1' }) }, 10_000);
  recorder.record('cart_add', added, (s) => s === 200);
  const cookie = cartCookie(added.reply.headers['set-cookie']);
  if (added.reply.status !== 200 || cookie === '') return false;
  const started = await send(agent, { ...store, method: 'POST', path: '/checkout', headers: { ...FORM, cookie, 'x-forwarded-for': shopper.ip }, body: '' }, 10_000);
  recorder.record('checkout_start', started, (s) => s === 303);
  const token = /\/c\/([A-Za-z0-9_-]+)/u.exec(started.reply.headers.location ?? '')?.[1];
  if (token === undefined) return false;
  const page = await send(agent, { host: '127.0.0.1', port: server.port, hostHeader: CHECKOUT_HOST, method: 'GET', path: `/c/${token}?zone=${server.zoneId}&method=cod`, headers: { 'x-forwarded-for': shopper.ip } }, 10_000);
  recorder.record('checkout_page', page, (s) => s === 200);
  const seen = /name="seen_total" value="([0-9]+)"/u.exec(page.reply.body)?.[1];
  if (seen === undefined) return false;
  const placed = await send(
    agent,
    {
      host: '127.0.0.1',
      port: server.port,
      hostHeader: CHECKOUT_HOST,
      method: 'POST',
      path: `/c/${token}`,
      headers: { ...FORM, 'x-forwarded-for': shopper.ip, 'idempotency-key': randomUUID() },
      body: form({ name: 'سعد', phone: shopper.phone, email: '', city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4', line2: '', notes: '', zone_id: server.zoneId, payment_method: 'cod', coupon: '', seen_total: seen }),
    },
    10_000,
  );
  recorder.record('order_place', placed, (s) => s === 303 && (placed.reply.headers.location ?? '').startsWith('/o/'));
  if (process.env['PERF_DEBUG'] !== undefined) console.log(`PERF place ${String(placed.reply.status)} ${placed.reply.headers.location ?? ''} ${placed.reply.body.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').slice(0, 300)}`);
  return placed.reply.status === 303;
}
