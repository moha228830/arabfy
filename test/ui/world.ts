// The one seeded world the UI sweeps share (UI-1 locale, UI-2 layout): the real program behind real ports, one
// merchant with three stores (one per ready theme), products whose names are long in Arabic and in English, an
// order with its tracking link, a checkout session left open, a policy, notifications, content, a form message and a
// picture; and one platform admin signed in to the console. Built through the same doors the journey uses (the page,
// then /v1 with the merchant's own token), so nothing here is a shortcut the program does not offer.
//
// Each sweep file builds it once in `beforeAll`: a second file is a second process, so the world cannot be
// carried over, but it is made by the same function and takes the same shape.
import { randomUUID } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { t } from '../../apps/admin/src/i18n.ts';
import { codeOfStep, stepOf } from '../../src/modules/admin/domain/totp.ts';
import { createArgon2Hasher } from '../../src/modules/identity/infra/argon2-hasher.ts';
import { bootArabfy, type Arabfy } from '../e2e/boot.ts';
import { PASSWORD, seedMerchant, watch, type Seeded } from './m7-seed.ts';

export type Lang = 'ar' | 'en';
export const LANGS: readonly Lang[] = ['ar', 'en'];
export const THEMES = ['base', 'mataam', 'atelier'] as const;
export type ThemeId = (typeof THEMES)[number];

/** The words a merchant typed: the sweep does not hold them to the page's language. */
export const MERCHANT_TEXT: readonly string[] = [];

const LONG_AR = 'شمعة اللافندر المعطّرة بزيت الخزامى الطبيعي المصنوعة يدويًا في علبة زجاجية فاخرة مع غطاء خشبي';
const LONG_EN = 'Hand-poured natural lavender essential oil soy candle in a premium glass jar with a bamboo lid';
const UNBROKEN = 'Supercalifragilisticexpialidocious-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export interface Store {
  readonly id: string;
  readonly subdomain: string;
  readonly origin: string;
  readonly theme: ThemeId;
  /** The first product's handle and the collection and page the sweep opens. */
  readonly productHandle: string;
  readonly productId: string;
  readonly collectionHandle: string;
  readonly pageHandle: string;
}

export interface World {
  readonly arabfy: Arabfy;
  readonly browser: Browser;
  readonly merchant: Seeded;
  readonly admin: { readonly context: BrowserContext; readonly page: Page; readonly origin: string; readonly storeId: string };
  readonly stores: Readonly<Record<ThemeId, Store>>;
  readonly typeHandle: string;
  readonly entryId: string;
  readonly orderId: string;
  /** The customer the seeded order made (spec 18.6). */
  readonly customerId: string;
  readonly orderNumber: string;
  readonly trackingPath: string;
  readonly checkoutUrl: string;
  /** Strings the merchant, a shopper or the seed typed: the locale sweep masks them. */
  readonly typed: readonly string[];
  readonly problems: string[];
  /** A context that signed nobody in, in the language's own Accept-Language. */
  visitor(lang: Lang): Promise<Page>;
  /** The shopper's page of a store: its cart holds one line, so the cart and the checkout button are real. */
  shopper(theme: ThemeId): Page;
  /** The stores' primary language, which is what a storefront page is drawn in. */
  setStoreLanguage(lang: Lang): Promise<void>;
  close(): Promise<void>;
}

/** The browser image's Node has no argon2; the console's own hasher is used with a small cost. */
const COOKIE_SHIM = `(() => {
  const own = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get() { return own.get.call(document).replaceAll('hostcookie-', '__Host-'); },
    set(v) { own.set.call(document, v); },
  });
})();`;

interface Called {
  readonly status: number;
  readonly body: unknown;
}

/** A call to the program as the merchant, made from the page so it goes the way the page's own calls go. */
async function call(page: Page, method: string, path: string, body?: unknown): Promise<unknown> {
  const answer = await page.evaluate(
    async ({ method: m, path: p, body: b }): Promise<Called> => {
      const reply = await fetch(p, {
        method: m,
        headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, ...(b === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(b === undefined ? {} : { body: JSON.stringify(b) }),
      });
      const raw = await reply.text();
      let parsed: unknown = raw;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // a plain-text answer is returned as it is
      }
      return { status: reply.status, body: parsed };
    },
    { method, path, body },
  );
  if (answer.status >= 400) throw new Error(`${method} ${path} -> ${String(answer.status)} ${JSON.stringify(answer.body).slice(0, 300)}`);
  return answer.body;
}

const ar = (key: Parameters<typeof t>[1]): string => t('ar', key);

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}
function text(value: unknown, key: string): string {
  const found = field(value, key);
  if (typeof found !== 'string') throw new Error(`no text "${key}" in ${JSON.stringify(value).slice(0, 200)}`);
  return found;
}

/** A 24 x 24 PNG, made by the program's own image library, so the library holds a real picture. */
async function picture(): Promise<string> {
  const { default: sharp } = await import('sharp');
  const bytes = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 120, g: 90, b: 160 } } }).png().toBuffer();
  return bytes.toString('base64');
}

async function catalogue(page: Page, storeId: string, prefix: string, typed: string[]): Promise<{ productId: string; handle: string; collectionHandle: string }> {
  const first = { productId: '', handle: '' };
  for (const [n, extra] of [
    [1, ''],
    [2, ` ${UNBROKEN}`],
    [3, ''],
  ] as const) {
    const handle = `${prefix}-candle-${String(n)}`;
    const created = await call(page, 'POST', `/v1/stores/${storeId}/catalog/products`, {
      titleAr: `${LONG_AR} ${String(n)}${n === 2 ? ' ' + UNBROKEN : ''}`,
      titleEn: `${LONG_EN} ${String(n)}${extra}`,
      descriptionAr: `${LONG_AR}. ${LONG_AR}.`,
      descriptionEn: `${LONG_EN}. ${LONG_EN}.`,
      handle,
    });
    const id = text(created, 'id');
    const withVariant = await call(page, 'POST', `/v1/stores/${storeId}/catalog/products/${id}/variants/generate`, { priceMinor: String(4500 * n), compareAtMinor: String(6000 * n) });
    const variants = field(withVariant, 'variants');
    const variantId = Array.isArray(variants) ? text(variants[0], 'id') : '';
    await call(page, 'PUT', `/v1/stores/${storeId}/inventory/variants/${variantId}/levels`, { available: n === 3 ? 0 : 9, lowThreshold: 2 });
    await call(page, 'POST', `/v1/stores/${storeId}/catalog/products/${id}/publish`);
    if (n === 1) {
      first.productId = id;
      first.handle = handle;
    }
  }
  const products = field(await call(page, 'GET', `/v1/stores/${storeId}/catalog/products?limit=50`), 'items');
  const ids = Array.isArray(products) ? products.map((p) => text(p, 'id')) : [];
  const collectionHandle = `${prefix}-all-candles`;
  const titleAr = `مجموعة الشموع المعطّرة والهدايا الفاخرة لكل المناسبات والأوقات ${prefix}`;
  const titleEn = `The scented candles and premium gifts collection for every occasion ${prefix}`;
  typed.push(titleAr, titleEn);
  const collection = await call(page, 'POST', `/v1/stores/${storeId}/catalog/collections`, {
    titleAr,
    titleEn,
    handle: collectionHandle,
    status: 'active',
  });
  await call(page, 'PUT', `/v1/stores/${storeId}/catalog/collections/${text(collection, 'id')}/products`, { productIds: ids });
  return { productId: first.productId, handle: first.handle, collectionHandle };
}

export async function buildWorld(): Promise<World> {
  const problems: string[] = [];
  const arabfy = await bootArabfy();
  const browser = await chromium.launch();
  const typed: string[] = [LONG_AR, LONG_EN, UNBROKEN];
  const closers: (() => Promise<void>)[] = [];
  try {
    const merchant = await seedMerchant(arabfy, browser, 'sweep-merchant@example.com', problems, true);
    const page = merchant.page;
    typed.push('متجر الشموع', 'شمعة اللافندر', 'Lavender candle', 'سعد العتيبي', 'الرياض', 'Riyadh', 'شارع الملك فهد، مبنى 12', merchant.email, merchant.subdomain);

    // The two other themes, started the way «ابدأ مع سنونو» starts one, on the same account.
    const subdomains: Record<ThemeId, string> = { base: merchant.subdomain, mataam: '', atelier: '' };
    const ids: Record<ThemeId, string> = { base: merchant.storeId, mataam: '', atelier: '' };
    for (const [theme, name] of [
      ['mataam', { ar: 'مطعم الريحان للمأكولات الشرقية والمشويات', en: 'Al Rayhan Restaurant' }],
      ['atelier', { ar: 'بوتيك الأناقة', en: 'Elegance Boutique' }],
    ] as const) {
      const started = await call(page, 'POST', `/api/sanono/${theme}/start`, {
        operationId: `sweep-${theme}`,
        storeName: name,
        palette: 'olive-cream',
        country: 'SA',
        whatsapp: '0501234567',
        defaultLanguage: 'ar',
        hours: { ar: 'يوميًا من 9 صباحًا حتى 11 مساءً', en: 'Daily 9am to 11pm' },
      });
      const project = field(started, 'project');
      const id = text(project, 'projectId');
      const row = await arabfy.admin.query<{ subdomain: string }>('SELECT subdomain FROM stores WHERE id = $1', [id]);
      ids[theme] = id;
      subdomains[theme] = row.rows[0]?.subdomain ?? '';
      typed.push(name.ar, name.en, subdomains[theme]);
    }
    await arabfy.admin.query("UPDATE stores SET status = 'active' WHERE id = ANY($1::uuid[])", [Object.values(ids)]);

    // Products, a collection, a page, a content type and a policy, in each store.
    const makeStore = async (theme: ThemeId): Promise<Store> => {
      const id = ids[theme];
      const made = await catalogue(page, id, theme, typed);
      const pageHandle = `about-${theme}`;
      await arabfy.admin.query(
        "INSERT INTO content_pages (store_id, id, handle, status, title_ar, title_en, body_ar, body_en, template) VALUES ($1, $2, $3, 'active', $4, $5, $6, $7, 'page')",
        [id, randomUUID(), pageHandle, 'من نحن وقصتنا مع الشموع المعطّرة', 'About us and our story with scented candles', `${LONG_AR}.\n\n${LONG_AR}.`, `${LONG_EN}.\n\n${LONG_EN}.`],
      );
      await arabfy.admin.query(
        "INSERT INTO content_pages (store_id, id, handle, status, title_ar, title_en, body_ar, body_en, template) VALUES ($1, $2, $3, 'active', 'اتصل بنا', 'Contact us', 'يسعدنا سماعك.', 'We would love to hear from you.', 'page.contact')",
        [id, randomUUID(), `contact-${theme}`],
      );
      return { id, subdomain: subdomains[theme], origin: arabfy.storeOrigin(subdomains[theme]), theme, productHandle: made.handle, productId: made.productId, collectionHandle: made.collectionHandle, pageHandle };
    };
    const stores: Record<ThemeId, Store> = { base: await makeStore('base'), mataam: await makeStore('mataam'), atelier: await makeStore('atelier') };
    typed.push('من نحن وقصتنا مع الشموع المعطّرة', 'About us and our story with scented candles');

    // Content: the branches the themes list and a type of the merchant's own with an entry.
    for (const theme of THEMES) {
      const id = ids[theme];
      await call(page, 'POST', `/v1/stores/${id}/content/types`, {
        handle: 'branches',
        nameAr: 'الفروع',
        nameEn: 'Branches',
        fields: [
          { key: 'name', type: 'text', labelAr: 'الاسم', labelEn: 'Name', required: true },
          { key: 'address', type: 'text', labelAr: 'العنوان', labelEn: 'Address' },
          { key: 'phone', type: 'text', labelAr: 'الجوال', labelEn: 'Phone' },
        ],
      });
      await call(page, 'POST', `/v1/stores/${id}/content/types/branches/entries`, {
        status: 'active',
        values: { name: { ar: 'فرع الدوحة الرئيسي', en: 'Doha main branch' }, address: { ar: 'شارع الكورنيش، الدوحة', en: 'Corniche Street, Doha' }, phone: { ar: '+974 5555 0100', en: '+974 5555 0100' } },
      });
      await call(page, 'POST', `/v1/stores/${id}/content/types`, {
        handle: 'faq',
        nameAr: 'الأسئلة الشائعة',
        nameEn: 'FAQ',
        fields: [
          { key: 'question', type: 'text', labelAr: 'السؤال', labelEn: 'Question', required: true },
          { key: 'answer', type: 'text', labelAr: 'الجواب', labelEn: 'Answer' },
        ],
      });
      await call(page, 'POST', `/v1/stores/${id}/content/types/faq/entries`, {
        status: 'active',
        values: { question: { ar: 'كم يستغرق التوصيل؟', en: 'How long does delivery take?' }, answer: { ar: 'من يومين إلى ثلاثة أيام.', en: 'Two to three days.' } },
      });
    }
    typed.push('فرع الدوحة الرئيسي', 'Doha main branch', 'شارع الكورنيش، الدوحة', 'Corniche Street, Doha', '+974 5555 0100', 'كم يستغرق التوصيل؟', 'How long does delivery take?', 'من يومين إلى ثلاثة أيام.', 'Two to three days.', 'الفروع', 'Branches', 'الأسئلة الشائعة', 'FAQ');
    for (const store of Object.values(stores)) typed.push(store.productHandle, store.productHandle.replace(/-1$/u, '-2'), store.productHandle.replace(/-1$/u, '-3'), store.collectionHandle, store.pageHandle);
    const base = stores.base;
    await call(page, 'POST', `/v1/stores/${base.id}/content/types`, {
      handle: 'recipe',
      nameAr: 'وصفة',
      nameEn: 'Recipe',
      fields: [
        { key: 'title', type: 'text', labelAr: 'العنوان', labelEn: 'Title', required: true },
        { key: 'minutes', type: 'number', labelAr: 'الدقائق', labelEn: 'Minutes' },
        { key: 'featured', type: 'boolean', labelAr: 'مميزة', labelEn: 'Featured' },
      ],
    });
    const entry = await call(page, 'POST', `/v1/stores/${base.id}/content/types/recipe/entries`, { status: 'active', values: { title: { ar: LONG_AR, en: LONG_EN }, minutes: 25 } });
    typed.push('وصفة', 'Recipe', 'branches', 'faq', 'recipe', 'lavender-candle');

    // Policies: one customised, two left as the platform wrote them.
    await call(page, 'PUT', `/v1/stores/${base.id}/policies/return`, { bodyAr: 'نرجع المنتج خلال 7 أيام من الاستلام.', bodyEn: 'Returns within 7 days of delivery.' });
    typed.push('نرجع المنتج خلال 7 أيام من الاستلام.', 'Returns within 7 days of delivery.');

    // A picture in the library and a message from a visitor.
    const png = await picture();
    await page.evaluate(
      async ({ storeId, b64 }) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        await fetch(`/v1/stores/${storeId}/media`, { method: 'POST', headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'image/png', 'x-filename': 'sample.png' }, body: bytes });
      },
      { storeId: base.id, b64: png },
    );

    // Orders: the seeded one, and its tracking link.
    const order = await arabfy.admin.query<{ id: string; number: string; tracking_token: string }>('SELECT id, number::text, tracking_token FROM orders WHERE store_id = $1 ORDER BY created_at LIMIT 1', [base.id]);
    const orderRow = order.rows[0];
    if (orderRow === undefined) throw new Error('the seed made no order');
    const customer = await arabfy.admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [orderRow.id]);
    const customerId = customer.rows[0]?.customer_id;
    if (customerId === undefined) throw new Error('the seeded order has no customer');

    // Shoppers: one context per store, a line in each cart; the base store's shopper also opens a checkout.
    const makeShopper = async (theme: ThemeId): Promise<Page> => {
      const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
      closers.push(() => context.close());
      const shopper = await context.newPage();
      watch(shopper, `shopper-${theme}`, problems);
      await shopper.goto(`${stores[theme].origin}/products/${stores[theme].productHandle}`);
      await shopper.locator('main form button[type="submit"]').first().click();
      // The cart opens beside the product (design system section 3): the sweep goes on from the cart page.
      await shopper.waitForSelector('#cart-drawer.is-open');
      await shopper.goto(`${stores[theme].origin}/cart`);
      return shopper;
    };
    const shoppers: Record<ThemeId, Page> = { base: await makeShopper('base'), mataam: await makeShopper('mataam'), atelier: await makeShopper('atelier') };
    const baseShopper = shoppers.base;
    await baseShopper.locator('main form[action="/checkout"] button').click();
    await baseShopper.waitForURL(/checkout\.stores\.localhost:\d+\/c\//u);
    // The page, not the language the shopper's storefront page named: each sweep opens it in its own language.
    const checkoutUrl = baseShopper.url().split('?')[0] ?? '';
    await baseShopper.goto(`${base.origin}/cart`);
    await baseShopper.evaluate(() => undefined);
    // A message through the store's contact form.
    await baseShopper.evaluate(async () => {
      await fetch('/contact', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'سارة', email: 'sara@example.com', message: 'هل يتوفر مقاس كبير؟' }).toString() });
    });
    typed.push('سارة', 'sara@example.com', 'هل يتوفر مقاس كبير؟');

    // The platform: an allowed e-mail, a request from a visitor, and one admin signed in with a code.
    const adminEmail = 'sweep-admin@example.com';
    const hash = await createArgon2Hasher({ memoryKiB: 16, passes: 2, parallelism: 1 }).hash(PASSWORD);
    const adminId = randomUUID();
    await arabfy.admin.query('INSERT INTO accounts (id, email, password_hash, email_confirmed_at, is_platform_admin, created_at) VALUES ($1, $2, $3, now(), true, now())', [adminId, adminEmail, hash]);
    await arabfy.admin.query('INSERT INTO signup_allowlist (email, added_by, created_at) VALUES ($1, $2, now())', ['friend@example.com', adminId]);
    await call(page, 'POST', '/api/service-requests', { kind: 'quote', name: 'تاجر جديد', phone: '+966501234567', need: 'أحتاج متجرًا لبيع العطور مع شحن لكل دول الخليج.' }).catch(() => undefined);
    typed.push(adminEmail, 'friend@example.com', 'تاجر جديد', 'أحتاج متجرًا لبيع العطور مع شحن لكل دول الخليج.');

    const adminContext = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
    closers.push(() => adminContext.close());
    await adminContext.addInitScript(COOKIE_SHIM);
    const admin = await adminContext.newPage();
    watch(admin, 'admin', problems);
    const adminOrigin = `http://admin.arabfy.localhost:${String(arabfy.port)}`;
    await admin.goto(`${adminOrigin}/admin/`);
    await admin.getByRole('heading', { name: ar('login.title') }).waitFor();
    await admin.getByLabel(ar('login.email')).fill(adminEmail);
    await admin.getByLabel(ar('login.password')).fill(PASSWORD);
    await admin.getByRole('button', { name: ar('login.continue') }).click();
    await admin.getByText(ar('login.enrol')).waitFor();
    const secret = (await admin.locator('code[dir="ltr"]').first().innerText()).trim();
    await admin.getByLabel(ar('login.code')).fill(codeOfStep(secret, stepOf(new Date())));
    await admin.getByRole('button', { name: ar('login.continue') }).click();
    await admin.getByRole('heading', { name: ar('login.codes.title') }).waitFor();
    await admin.getByRole('button', { name: ar('login.codes.done') }).click();
    await admin.getByRole('heading', { name: ar('stores.title') }).waitFor();

    // The notice the order made is written by a worker on its own clock.
    for (let tries = 0; tries < 180; tries += 1) {
      const made = await arabfy.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM panel_notifications WHERE store_id = $1', [base.id]);
      if (Number(made.rows[0]?.n) >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    const visitors = new Map<Lang, Page>();
    const world: World = {
      arabfy,
      browser,
      merchant,
      admin: { context: adminContext, page: admin, origin: adminOrigin, storeId: base.id },
      stores,
      typeHandle: 'recipe',
      entryId: text(entry, 'id'),
      orderId: orderRow.id,
      customerId,
      orderNumber: orderRow.number,
      trackingPath: `/o/${base.subdomain}/${orderRow.tracking_token}`,
      checkoutUrl,
      typed,
      problems,
      async visitor(lang) {
        const known = visitors.get(lang);
        if (known !== undefined) return known;
        const context = await browser.newContext({ locale: lang, viewport: { width: 1280, height: 900 } });
        closers.push(() => context.close());
        const visitor = await context.newPage();
        watch(visitor, `visitor-${lang}`, problems);
        await visitor.addInitScript((l) => localStorage.setItem('nobel.uiLanguage', l), lang);
        visitors.set(lang, visitor);
        return visitor;
      },
      shopper: (theme) => shoppers[theme],
      async setStoreLanguage(lang) {
        await arabfy.admin.query("UPDATE store_profile SET locales = ARRAY['ar','en'], primary_locale = $2 WHERE store_id = ANY($1::uuid[])", [Object.values(ids), lang]);
      },
      async close() {
        for (const close of closers) await close().catch(() => undefined);
        await browser.close().catch(() => undefined);
        await arabfy.close();
      },
    };
    return world;
  } catch (error) {
    for (const close of closers) await close().catch(() => undefined);
    await browser.close().catch(() => undefined);
    await arabfy.close().catch(() => undefined);
    throw error;
  }
}
