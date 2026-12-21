// SEC-1 (spec 17): a shopper's phone, address and name never appear in the logs. Proved end to end: the real program
// (`startApplication`, real listeners) with its log streams captured, orders placed through the real checkout pages,
// the errors those paths raise (invalid input, a conflict, a replayed session, a failed lookup), the contact form, the page's
// own error reports, a server error whose own words repeat what was typed, and the background jobs delivering the mail.
// Not one line may hold any piece of what the shopper typed, in any digit script or word order.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { captureLogs, type LogCapture } from './log-capture.ts';
import { bootProgram, type Answer, type Program, type Shop } from './program-kit.ts';

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

/** What the shopper typed. Every word of it is looked for in the logs; none may be found. */
const TYPED = {
  name: 'زبون-سري-٧٧ Zubaida Hidden',
  phone: '0511122233',
  email: 'quiet.shopper@mail-example.org',
  city: 'Secretville',
  line1: 'Hidden Alley 99 Block Z',
  line2: 'Floor Nine Flat Twelve',
  notes: 'Leave-at-door-code-4711',
  message: 'Please-call-me-about-the-blue-sofa',
};

/** The words a log must not hold: whole fields, each word of them, and the number in the forms a person writes it. */
const WORDS = [TYPED.name, ...TYPED.name.split(/\s+/u), TYPED.city, TYPED.line1, ...TYPED.line1.split(' '), TYPED.line2, ...TYPED.line2.split(' '), TYPED.notes, TYPED.message, TYPED.email, 'quiet.shopper', 'Zubaida', 'Secretville', 'Alley', 'sofa']
  .filter((word) => word.length > 3)
  .map((word) => word.toLowerCase());
const NUMBER = '511122233';

/** Every digit of a text as an ASCII one, with the separators gone: a number is found whatever way it was written or cut. */
const digitsOf = (text: string): string =>
  text
    .replace(/[٠-٩۰-۹]/gu, (d) => String(((d.codePointAt(0) ?? 0) - 0x660) % 0x90))
    .replace(/\D/gu, '');

function leaksOf(lines: readonly string[]): string[] {
  const found: string[] = [];
  for (const line of lines) {
    const lower = line.toLowerCase();
    for (const word of WORDS) if (lower.includes(word)) found.push(`"${word}" in ${line.slice(0, 160)}`);
    const digits = digitsOf(line);
    if (digits.includes(NUMBER) || digits.includes(NUMBER.split('').toReversed().join(''))) found.push(`the number in ${line.slice(0, 160)}`);
  }
  return found;
}

/** A route that fails the way a database does: its words repeat the values the statement was given. */
const BOOM: RoutePlugin = (routes) => {
  routes.post('/v1/security-test/boom', { kind: 'public' }, () => {
    throw Object.assign(new Error(`invalid input syntax for type uuid: "${TYPED.phone} ${TYPED.line1} ${TYPED.name}"`), { code: '22P02', detail: `Key (phone)=(${TYPED.phone}) is ${TYPED.email}` });
  });
};

let capture: LogCapture;
let p: Program;
let shop: Shop;
const answers: Answer[] = [];

const store = async (call: Parameters<Program['send']>[0]): Promise<Answer> => {
  const answer = await p.send(call);
  answers.push(answer);
  return answer;
};

async function cartWith(variantId: string, quantity: number): Promise<string> {
  const added = await store({ host: shop.host, method: 'POST', path: '/cart/add', body: `id=${variantId}&quantity=${String(quantity)}`, headers: FORM });
  const cookie = added.headers['set-cookie'];
  return /__Host-cart=([^;]+)/u.exec(Array.isArray(cookie) ? cookie.join(',') : (cookie ?? ''))?.[1] ?? '';
}

async function checkoutSession(variantId: string, quantity: number): Promise<{ path: string; key: string }> {
  const cart = await cartWith(variantId, quantity);
  const started = await store({ host: shop.host, method: 'POST', path: '/checkout', body: '', headers: { ...FORM, cookie: `__Host-cart=${cart}` } });
  const path = new URL(String(started.headers['location'] ?? 'http://x/')).pathname;
  const page = await store({ host: `checkout.${p.domains.stores}`, path });
  return { path, key: /name="idempotency_key" value="([^"]+)"/u.exec(page.body)?.[1] ?? '' };
}

const typed = (key: string, over: Record<string, string> = {}): string =>
  new URLSearchParams({ idempotency_key: key, name: TYPED.name, phone: TYPED.phone, email: TYPED.email, city: TYPED.city, line1: TYPED.line1, line2: TYPED.line2, notes: TYPED.notes, zone_id: shop.zoneId, payment_method: 'cod', ...over }).toString();

beforeAll(async () => {
  capture = captureLogs();
  p = await bootProgram({ scheme: 'http', plugins: [BOOM] });
  shop = await p.shop();
}, 120_000);
afterAll(async () => {
  await p.stop();
  capture.stop();
});

describe('SEC-1: what a shopper types never reaches a log', () => {
  it('sees the logs at all: the program\'s own lines and the server\'s are both captured', () => {
    expect(capture.text()).toContain('"event":"listening"');
    expect(capture.text()).toContain('Server listening');
  });

  it('keeps the shopper out of the logs when a page, a search and the cart are asked with it in the address', async () => {
    const host = shop.host;
    const query = new URLSearchParams({ q: TYPED.phone, name: TYPED.name, phone: TYPED.phone, address: TYPED.line1 }).toString();
    for (const path of [`/search?${query}`, `/?${query}`, `/products/none?${query}`, `/policies/return?${query}`]) await store({ host, path });
    await store({ host: p.domains.platform, path: `/search?${query}`, storefront: false });
    await store({ host: `checkout.${p.domains.stores}`, path: `/track/${shop.subdomain}?${query}` });
    expect(leaksOf(capture.lines())).toEqual([]);
  });

  it('logs nothing of an order placed through the real checkout, nor of the errors on the way', async () => {
    // Invalid input: a number that is no number, with a name and an address beside it.
    const first = await checkoutSession(shop.variantId, 1);
    const invalid = await store({ host: `checkout.${p.domains.stores}`, method: 'POST', path: first.path, body: typed(first.key, { phone: `x${TYPED.phone}y` }), headers: FORM });
    expect(invalid.status).toBeGreaterThanOrEqual(400);
    expect(invalid.status).toBeLessThan(500);
    // A conflict: the one of a thing there is one of, bought by another shopper while this one read the page (the cart itself holds a line to the stock).
    const scarce = await checkoutSession(shop.scarceVariantId, 1);
    const rival = await checkoutSession(shop.scarceVariantId, 1);
    const taken = await store({ host: `checkout.${p.domains.stores}`, method: 'POST', path: rival.path, body: typed(rival.key), headers: FORM });
    expect(taken.status).toBe(303);
    const conflict = await store({ host: `checkout.${p.domains.stores}`, method: 'POST', path: scarce.path, body: typed(scarce.key), headers: FORM });
    expect(conflict.status).toBeGreaterThanOrEqual(400);
    // The order itself, in both languages of the page, then the session used again, and a lookup that misses.
    const ok = await store({ host: `checkout.${p.domains.stores}`, method: 'POST', path: first.path, body: typed(first.key), headers: FORM });
    expect(ok.status).toBe(303);
    const again = await store({ host: `checkout.${p.domains.stores}`, method: 'POST', path: first.path, body: typed(first.key), headers: FORM });
    // The same session and key again is the same order, told again; another key on the used session is no order.
    expect(again.status).toBe(303);
    const other = await store({ host: `checkout.${p.domains.stores}`, method: 'POST', path: first.path, body: typed('another-key-0123456789'), headers: FORM });
    expect(other.status).toBe(404);
    await store({ host: `checkout.${p.domains.stores}`, path: new URL(String(ok.headers['location']), 'http://x').pathname, headers: { 'accept-language': 'en' } });
    for (const phone of [TYPED.phone, '+966 51 112 2233', '٠٥١١١٢٢٢٣٣']) await store({ host: `checkout.${p.domains.stores}`, method: 'POST', path: `/track/${shop.subdomain}`, body: new URLSearchParams({ number: '1', phone }).toString(), headers: FORM });
    expect(leaksOf(capture.lines())).toEqual([]);
  }, 60_000);

  it('logs nothing of the contact form, accepted or refused, nor of the page\'s error reports', async () => {
    const fields = { name: TYPED.name, email: TYPED.email, phone: TYPED.phone, message: `${TYPED.message} ${TYPED.line1}` };
    await store({ host: shop.host, method: 'POST', path: '/contact', body: new URLSearchParams(fields).toString(), headers: FORM });
    await store({ host: shop.host, method: 'POST', path: '/contact', body: new URLSearchParams({ ...fields, email: 'not-an-email' }).toString(), headers: { ...FORM, accept: 'application/json' } });
    await store({ host: shop.host, method: 'POST', path: '/newsletter', body: new URLSearchParams({ email: TYPED.email }).toString(), headers: FORM });
    const report = JSON.stringify({ message: `TypeError at ${TYPED.phone} for ${TYPED.email}`, stack: TYPED.line1 });
    await store({ host: p.domains.platform, method: 'POST', path: '/api/errors/client', body: report, headers: { 'content-type': 'application/json' }, storefront: false });
    expect(leaksOf(capture.lines())).toEqual([]);
  });

  it('logs nothing of a server error whose own words repeat what was typed', async () => {
    const body = JSON.stringify({ phone: TYPED.phone, name: TYPED.name, address: { line1: TYPED.line1 } });
    const boom = await store({ host: p.domains.platform, method: 'POST', path: '/v1/security-test/boom', body, headers: { 'content-type': 'application/json' }, storefront: false });
    expect(boom.status).toBe(500);
    expect(boom.body).not.toContain(TYPED.phone);
    // The failure itself is logged (so someone can find it), as what it is.
    const line = capture.lines().find((one) => one.includes('request.failed'));
    expect(line).toBeDefined();
    expect(line).toContain('22P02');
    expect(leaksOf(capture.lines())).toEqual([]);
  });

  it('logs nothing once the background jobs have delivered the order\'s mail, the funnel and the notices', async () => {
    await vi.waitFor(
      async () => {
        const mail = await p.td.admin.query<{ status: string }>("SELECT status FROM notification_mails WHERE store_id = $1 AND kind = 'new_order'", [shop.storeId]);
        expect(mail.rows.length).toBeGreaterThan(0);
        expect(mail.rows.every((row) => row.status === 'sent')).toBe(true);
        const open = await p.td.admin.query('SELECT 1 FROM outbox_events WHERE store_id = $1 AND done_at IS NULL', [shop.storeId]);
        expect(open.rows).toHaveLength(0);
      },
      { timeout: 20_000, interval: 100 },
    );
    // The mail of the shopper's own confirmation went to the log transport: its line names the kind, not the address.
    expect(capture.text()).toContain('"event":"mail.notification"');
    expect(leaksOf(capture.lines())).toEqual([]);
  }, 40_000);

  it('has really sent those requests: the answers are the program\'s, not refusals of the test', () => {
    expect(answers.length).toBeGreaterThan(20);
    expect(answers.filter((a) => a.status === 303).length).toBeGreaterThan(3);
    expect(answers.every((a) => a.status < 600 && a.status > 0)).toBe(true);
  });
});
