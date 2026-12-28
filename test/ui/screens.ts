// Every screen the sweeps visit, enumerated from the program's own lists so a new screen is covered by being
// added, and a screen that exists but is not here fails `coverageProblems()`:
//   panel     the `screen` names of apps/panel/src/lib/router.ts (a Record over the type: a new one is a type error too)
//   admin     the sections of apps/admin/src/app.tsx, the store page, and the sign-in's three steps
//   checkout  the checkout page, its refusal, its notice, the tracking pages and the lookup form
//   policy    STORE_POLICY_KINDS (the store host's pages)        legal  LEGAL_KINDS (the platform host's)
//   theme     every `templates/*.json` of every folder under themes/ that is a ready theme
//   nobel     the views and steps of apps/web/index.html
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { LEGAL_KINDS } from '../../src/modules/policies/domain/legal-types.ts';
import { STORE_POLICY_KINDS } from '../../src/modules/policies/domain/store-policies.ts';
import type { Route } from '../../apps/panel/src/lib/router.ts';
import { PASSWORD } from './m7-seed.ts';
import { t as adminT } from '../../apps/admin/src/i18n.ts';
import { THEMES, type Lang, type ThemeId, type World } from './world.ts';
import { randomUUID } from 'node:crypto';
import { createArgon2Hasher } from '../../src/modules/identity/infra/argon2-hasher.ts';
import { codeOfStep, stepOf } from '../../src/modules/admin/domain/totp.ts';

export type App = 'panel' | 'admin' | 'checkout' | 'tracking' | 'policy' | 'legal' | 'theme' | 'nobel';

export interface Screen {
  readonly id: string;
  readonly app: App;
  /** Opens the screen in `lang`, drawn and settled, and gives the page it is on. */
  open(world: World, lang: Lang): Promise<Page>;
}

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('load');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForLoadState('networkidle').catch(() => undefined);
}

// ---------------------------------------------------------------- panel

type PanelScreen = Route['screen'];

interface PanelSpec {
  readonly hash: (world: World) => string;
  /** More views of the same screen: a refusal, an empty list. */
  readonly extra?: Readonly<Record<string, (world: World) => string>>;
}

const MISSING = '00000000-0000-4000-8000-000000000000';
const inStore = (world: World, rest: string): string => `#/stores/${world.stores.base.id}${rest}`;

/** One entry per screen of the panel's router: the type makes a screen without one a compile error. */
const PANEL: Readonly<Record<PanelScreen, PanelSpec>> = {
  stores: { hash: () => '#/' },
  notFound: { hash: () => '#/nowhere/at/all' },
  home: { hash: (w) => inStore(w, '') },
  products: { hash: (w) => inStore(w, '/products') },
  'product-new': { hash: (w) => inStore(w, '/products/new') },
  product: { hash: (w) => inStore(w, `/products/${w.stores.base.productId}`), extra: { missing: (w) => inStore(w, `/products/${MISSING}`) } },
  'stock-history': { hash: (w) => inStore(w, `/products/${w.stores.base.productId}/stock/${MISSING}`) },
  collections: { hash: (w) => inStore(w, '/collections') },
  content: { hash: (w) => inStore(w, '/content') },
  'type-new': { hash: (w) => inStore(w, '/content/_new') },
  'type-edit': { hash: (w) => inStore(w, `/content/${w.typeHandle}/edit`) },
  entries: { hash: (w) => inStore(w, `/content/${w.typeHandle}`) },
  'entry-new': { hash: (w) => inStore(w, `/content/${w.typeHandle}/entries/new`) },
  entry: { hash: (w) => inStore(w, `/content/${w.typeHandle}/entries/${w.entryId}`), extra: { missing: (w) => inStore(w, `/content/${w.typeHandle}/entries/${MISSING}`) } },
  submissions: { hash: (w) => inStore(w, '/submissions') },
  media: { hash: (w) => inStore(w, '/media') },
  orders: { hash: (w) => inStore(w, '/orders') },
  'to-collect': { hash: (w) => inStore(w, '/orders/to-collect') },
  order: { hash: (w) => inStore(w, `/orders/${w.orderId}`), extra: { missing: (w) => inStore(w, `/orders/${MISSING}`) } },
  'order-sheet': { hash: (w) => inStore(w, `/orders/${w.orderId}/sheet`) },
  customers: { hash: (w) => inStore(w, '/customers') },
  customer: { hash: (w) => inStore(w, `/customers/${w.customerId}`), extra: { missing: (w) => inStore(w, `/customers/${MISSING}`) } },
  abandoned: { hash: (w) => inStore(w, '/abandoned') },
  reviews: { hash: (w) => inStore(w, '/reviews') },
  campaigns: { hash: (w) => inStore(w, '/campaigns') },
  offers: { hash: (w) => inStore(w, '/offers') },
  discounts: { hash: (w) => inStore(w, '/discounts') },
  shipping: { hash: (w) => inStore(w, '/shipping') },
  payment: { hash: (w) => inStore(w, '/payment') },
  apps: { hash: (w) => inStore(w, '/apps') },
  tax: { hash: (w) => inStore(w, '/tax') },
  reports: { hash: (w) => inStore(w, '/reports') },
  report: { hash: (w) => inStore(w, '/reports/sales'), extra: { products: (w) => inStore(w, '/reports/products') } },
  traffic: { hash: (w) => inStore(w, '/traffic') },
  'gift-cards': { hash: (w) => inStore(w, '/gift-cards') },
  loyalty: { hash: (w) => inStore(w, '/loyalty') },
  affiliates: { hash: (w) => inStore(w, '/affiliates') },
  tracking: { hash: (w) => inStore(w, '/tracking') },
  activity: { hash: (w) => inStore(w, '/activity') },
  security: { hash: () => '#/account/security' },
  'sales-settings': { hash: (w) => inStore(w, '/settings') },
  'store-settings': { hash: (w) => inStore(w, '/general') },
  'low-stock': { hash: (w) => inStore(w, '/low-stock') },
  customize: { hash: (w) => inStore(w, '/customize') },
  plan: { hash: (w) => inStore(w, '/plan') },
  policies: { hash: (w) => inStore(w, '/policies') },
  notifications: { hash: (w) => inStore(w, '/notifications') },
  'admin-access': { hash: (w) => inStore(w, '/admin-access') },
  staff: { hash: (w) => inStore(w, '/staff') },
  developers: { hash: (w) => inStore(w, '/developers') },
  invite: { hash: () => '#/invite/inv_noSuchInvitation' },
};

async function openPanel(world: World, lang: Lang, hash: string): Promise<Page> {
  const page = world.merchant.page;
  if (!page.url().startsWith(world.arabfy.origin)) await page.goto(`${world.arabfy.origin}/`);
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), lang);
  await page.goto(`${world.arabfy.origin}/panel/${hash}`);
  await page.reload();
  await page.locator('main').first().waitFor();
  await settle(page);
  await page.locator('main .loading').first().waitFor({ state: 'detached' });
  return page;
}

function panelScreens(): Screen[] {
  const out: Screen[] = [];
  for (const [name, spec] of Object.entries(PANEL)) {
    out.push({ id: `panel:${name}`, app: 'panel', open: (world, lang) => openPanel(world, lang, spec.hash(world)) });
    for (const [more, hash] of Object.entries(spec.extra ?? {})) out.push({ id: `panel:${name}:${more}`, app: 'panel', open: (world, lang) => openPanel(world, lang, hash(world)) });
  }
  out.push({
    id: 'panel:signed-out',
    app: 'panel',
    async open(world, lang) {
      const page = await world.visitor(lang);
      await page.goto(`${world.arabfy.origin}/panel/#/`);
      await page.reload();
      await page.locator('main').first().waitFor();
      await settle(page);
      return page;
    },
  });
  return out;
}

// ---------------------------------------------------------------- admin

const ADMIN_SECTIONS = ['stores', 'requests', 'allowlist', 'jobs', 'metrics', 'audit', 'health'] as const;

async function openAdmin(world: World, lang: Lang, hash: string): Promise<Page> {
  const page = world.admin.page;
  if (!page.url().startsWith(world.admin.origin)) await page.goto(`${world.admin.origin}/admin/`);
  await page.evaluate((l) => localStorage.setItem('arabfy.adminLanguage', l), lang);
  await page.goto(`${world.admin.origin}/admin/#/${hash}`);
  await page.reload();
  await page.locator('main h1').first().waitFor();
  await settle(page);
  await page.locator('main .loading').first().waitFor({ state: 'detached' });
  return page;
}

type LoginStep = 'password' | 'code' | 'enrol' | 'codes';

/** The sign-in in a context of its own, taken to the step: each step is a state the console shows once. */
async function openAdminLogin(world: World, lang: Lang, step: LoginStep): Promise<Page> {
  const context = await world.browser.newContext({ locale: lang, viewport: { width: 1280, height: 900 } });
  await context.addInitScript((l) => localStorage.setItem('arabfy.adminLanguage', l), lang);
  await context.addInitScript(`(() => {
    const own = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    Object.defineProperty(document, 'cookie', { configurable: true, get() { return own.get.call(document).replaceAll('hostcookie-', '__Host-'); }, set(v) { own.set.call(document, v); } });
  })();`);
  const page = await context.newPage();
  page.on('close', () => void context.close().catch(() => undefined));
  await page.goto(`${world.admin.origin}/admin/`);
  const say = (key: Parameters<typeof adminT>[1]): string => adminT(lang, key);
  await page.getByRole('heading', { name: say('login.title') }).waitFor();
  if (step === 'password') return page;
  const email = step === 'code' ? 'sweep-admin@example.com' : `sweep-${step}-${lang}-${randomUUID().slice(0, 8)}@example.com`;
  if (step !== 'code') {
    const hash = await createArgon2Hasher({ memoryKiB: 16, passes: 2, parallelism: 1 }).hash(PASSWORD);
    await world.arabfy.admin.query('INSERT INTO accounts (id, email, password_hash, email_confirmed_at, is_platform_admin, created_at) VALUES ($1, $2, $3, now(), true, now())', [randomUUID(), email, hash]);
  }
  await page.getByLabel(say('login.email')).fill(email);
  await page.getByLabel(say('login.password')).fill(PASSWORD);
  await page.getByRole('button', { name: say('login.continue') }).click();
  if (step === 'code') {
    await page.getByLabel(say('login.code')).waitFor();
    return page;
  }
  await page.getByText(say('login.enrol')).waitFor();
  if (step === 'enrol') return page;
  const secret = (await page.locator('code[dir="ltr"]').first().innerText()).trim();
  await page.getByLabel(say('login.code')).fill(codeOfStep(secret, stepOf(new Date())));
  await page.getByRole('button', { name: say('login.continue') }).click();
  await page.getByRole('heading', { name: say('login.codes.title') }).waitFor();
  return page;
}

function adminScreens(): Screen[] {
  const out: Screen[] = ADMIN_SECTIONS.map((section) => ({ id: `admin:${section}`, app: 'admin' as const, open: (world: World, lang: Lang) => openAdmin(world, lang, section) }));
  out.push({ id: 'admin:store', app: 'admin', open: (world, lang) => openAdmin(world, lang, `stores/${world.admin.storeId}`) });
  for (const step of ['password', 'code', 'enrol', 'codes'] as const) out.push({ id: `admin:login-${step}`, app: 'admin', open: (world, lang) => openAdminLogin(world, lang, step) });
  return out;
}

// ---------------------------------------------------------------- checkout, tracking, policies, legal

function checkoutOrigin(world: World): string {
  return `http://checkout.${world.arabfy.storesDomain}:${String(world.arabfy.port)}`;
}

async function visit(world: World, lang: Lang, url: string): Promise<Page> {
  const page = await world.visitor(lang);
  await page.goto(url);
  await settle(page);
  return page;
}

function checkoutScreens(): Screen[] {
  return [
    { id: 'checkout:page', app: 'checkout', open: (world, lang) => visit(world, lang, world.checkoutUrl) },
    {
      id: 'checkout:coupon-refused',
      app: 'checkout',
      async open(world, lang) {
        const page = await visit(world, lang, world.checkoutUrl);
        await page.locator('#f-name').fill('سعد');
        await page.locator('#f-phone').fill('+966501234567');
        await page.locator('#f-city').fill('الرياض');
        await page.locator('#f-line1').fill('شارع الملك فهد');
        await page.locator('#f-coupon').fill('NOT-A-COUPON');
        await Promise.all([page.waitForNavigation(), page.locator('button[name="intent"][value="preview"]').click()]);
        await settle(page);
        return page;
      },
    },
    { id: 'checkout:unknown-session', app: 'checkout', open: (world, lang) => visit(world, lang, `${checkoutOrigin(world)}/c/not-a-session-0000000000000000`) },
    { id: 'tracking:order', app: 'tracking', open: (world, lang) => visit(world, lang, `${checkoutOrigin(world)}${world.trackingPath}`) },
    { id: 'tracking:unknown-order', app: 'tracking', open: (world, lang) => visit(world, lang, `${checkoutOrigin(world)}/o/${world.stores.base.subdomain}/not-a-link-0000000000000000`) },
    { id: 'tracking:lookup', app: 'tracking', open: (world, lang) => visit(world, lang, `${checkoutOrigin(world)}/track/${world.stores.base.subdomain}`) },
    {
      id: 'tracking:lookup-miss',
      app: 'tracking',
      async open(world, lang) {
        const page = await visit(world, lang, `${checkoutOrigin(world)}/track/${world.stores.base.subdomain}`);
        await page.locator('input[name="number"]').fill('999999');
        await page.locator('input[name="phone"]').fill('+966500000000');
        await Promise.all([page.waitForNavigation(), page.locator('form button[type="submit"]').click()]);
        await settle(page);
        return page;
      },
    },
    {
      id: 'tracking:lookup-found',
      app: 'tracking',
      async open(world, lang) {
        const page = await visit(world, lang, `${checkoutOrigin(world)}/track/${world.stores.base.subdomain}`);
        await page.locator('input[name="number"]').fill(world.orderNumber);
        await page.locator('input[name="phone"]').fill('+966501234567');
        await Promise.all([page.waitForNavigation(), page.locator('form button[type="submit"]').click()]);
        await settle(page);
        return page;
      },
    },
  ];
}

const policyScreens = (): Screen[] => STORE_POLICY_KINDS.map((kind) => ({ id: `policy:${kind}`, app: 'policy' as const, open: (world: World, lang: Lang) => visit(world, lang, `${world.stores.base.origin}/policies/${kind}?lang=${lang}`) }));
const legalScreens = (): Screen[] => LEGAL_KINDS.map((kind) => ({ id: `legal:${kind}`, app: 'legal' as const, open: (world: World, lang: Lang) => visit(world, lang, `${world.arabfy.origin}/legal/${lang}/${kind}`) }));

// ---------------------------------------------------------------- themes

/** The address each template is drawn at. A template with no entry here is a failure of `coverageProblems`. */
const TEMPLATE_PATH: Readonly<Record<string, (store: World['stores'][ThemeId]) => string>> = {
  index: () => '/',
  product: (s) => `/products/${s.productHandle}`,
  collection: (s) => `/collections/${s.collectionHandle}`,
  'list-collections': () => '/collections',
  cart: () => '/cart',
  search: () => '/search?q=%D8%B4%D9%85%D8%B9%D8%A9',
  page: (s) => `/pages/${s.pageHandle}`,
  'page.contact': (s) => `/pages/contact-${s.theme}`,
  '404': () => '/this-page-does-not-exist',
};

const isTheme = (name: string): name is ThemeId => (THEMES as readonly string[]).includes(name);

function themeFolders(): string[] {
  return readdirSync(`${ROOT}themes`, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && entry.name !== 'sample-media')
    .map((entry) => entry.name);
}

function templatesOf(theme: string): string[] {
  return readdirSync(`${ROOT}themes/${theme}/templates`)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length));
}

function themeScreens(): Screen[] {
  const out: Screen[] = [];
  // Every look a new store is offered is the base theme under a preset (design system section 5): its templates, drawn in each.
  for (const theme of THEMES) {
    for (const template of templatesOf('base')) {
      const path = TEMPLATE_PATH[template];
      out.push({
        id: `theme:${theme}:${template}`,
        app: 'theme',
        async open(world, lang) {
          if (!isTheme(theme) || path === undefined) throw new Error(`no address for the template ${template} of ${theme}`);
          const store = world.stores[theme];
          await world.setStoreLanguage(lang);
          const page = world.shopper(theme);
          await page.goto(`${store.origin}${path(store)}`);
          await settle(page);
          return page;
        },
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- nobel's page

async function openNobel(world: World, lang: Lang, hash: string, ready: string, signedIn: boolean): Promise<Page> {
  const page = signedIn ? world.merchant.page : await world.visitor(lang);
  if (signedIn) {
    if (!page.url().startsWith(world.arabfy.origin)) await page.goto(`${world.arabfy.origin}/`);
    await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), lang);
  }
  await page.goto(`${world.arabfy.origin}/${hash}`);
  await page.reload();
  await page.waitForSelector(ready);
  await settle(page);
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none !important;transition:none !important}' });
  return page;
}

const guest = (id: string, hash: string, ready: string): Screen => ({ id: `nobel:${id}`, app: 'nobel', open: (world, lang) => openNobel(world, lang, hash, ready, false) });
const member = (id: string, hash: string, ready: string): Screen => ({ id: `nobel:${id}`, app: 'nobel', open: (world, lang) => openNobel(world, lang, hash, ready, true) });

function nobelScreens(): Screen[] {
  return [
    guest('landing', '#/', '#ld-signup'),
    guest('store', '#/store', '#ld-store-main:not([hidden])'),
    guest('store-quote', '#/store/quote', '#ld-store-main:not([hidden])'),
    {
      id: 'nobel:sign-up',
      app: 'nobel',
      async open(world, lang) {
        const page = await openNobel(world, lang, '#/', '#ld-signup', false);
        await page.click('#ld-signup');
        await page.waitForSelector('#auth:not(.hidden)');
        return page;
      },
    },
    {
      id: 'nobel:sign-in',
      app: 'nobel',
      async open(world, lang) {
        const page = await openNobel(world, lang, '#/', '#ld-login', false);
        await page.click('#ld-login');
        await page.waitForSelector('#auth:not(.hidden)');
        return page;
      },
    },
    {
      id: 'nobel:recover',
      app: 'nobel',
      async open(world, lang) {
        const page = await openNobel(world, lang, '#/', '#ld-login', false);
        await page.click('#ld-login');
        await page.waitForSelector('#auth:not(.hidden)');
        await page.click('#auth-forgot');
        await page.waitForSelector('#step-recover:not(.hidden)');
        return page;
      },
    },
    {
      id: 'nobel:recovery-codes',
      app: 'nobel',
      async open(world, lang) {
        const context = await world.browser.newContext({ locale: lang, viewport: { width: 1280, height: 900 } });
        await context.addInitScript((l) => localStorage.setItem('nobel.uiLanguage', l), lang);
        const page = await context.newPage();
        page.on('close', () => void context.close().catch(() => undefined));
        await page.goto(`${world.arabfy.origin}/`);
        await page.click('#ld-signup');
        await page.waitForSelector('#auth:not(.hidden)');
        await page.fill('#email', `sweep-codes-${lang}-${randomUUID().slice(0, 8)}@example.com`);
        await page.fill('#password', PASSWORD);
        await page.click('#auth-submit');
        await page.waitForSelector('#step-codes:not(.hidden)');
        await settle(page);
        return page;
      },
    },
    member('dashboard', '#/', '#hero-input'),
    member('projects', '#/projects', '#view-projects:not(.hidden)'),
    member('templates', '#/sanono', '#view-sanono:not(.hidden) .sanono-card'),
    {
      id: 'nobel:template-start',
      app: 'nobel',
      async open(world, lang) {
        const page = await openNobel(world, lang, '#/sanono', '#view-sanono:not(.hidden) .sanono-card.sanono-live', true);
        await page.locator('.sanono-card.sanono-live .sanono-actions button.primary').first().click();
        await page.waitForSelector('.sanono-sheet');
        return page;
      },
    },
    { id: 'nobel:editor', app: 'nobel', open: (world, lang) => openNobel(world, lang, `#/p/${world.stores.base.id}`, '#view-editor:not(.hidden)', true) },
  ];
}

// ---------------------------------------------------------------- the whole list, and what it must cover

export function allScreens(): Screen[] {
  return [...panelScreens(), ...adminScreens(), ...checkoutScreens(), ...policyScreens(), ...legalScreens(), ...themeScreens(), ...nobelScreens()];
}

/** What the program has that the sweep does not visit. Empty means every screen is covered. */
const read = (path: string): string => readFileSync(`${ROOT}${path}`, 'utf8');

export function coverageProblems(): string[] {
  const problems: string[] = [];

  const router = read('apps/panel/src/lib/router.ts');
  const union = /export type Route =([\s\S]*?);\n/u.exec(router)?.[1] ?? '';
  const named = new Set([...union.matchAll(/screen: '([^']+)'/gu)].map((m) => m[1] ?? ''));
  if (named.size < 20) problems.push(`the panel's router lists only ${String(named.size)} screens: its type was not read`);
  for (const name of named) if (!(name in PANEL)) problems.push(`panel screen "${name}" is not swept`);
  for (const name of Object.keys(PANEL)) if (!named.has(name)) problems.push(`the sweep names a panel screen the router does not have: "${name}"`);
  const hashed = new Set([...read('apps/panel/src/lib/router.ts').matchAll(/case '([^']+)':/gu)].map((m) => m[1] ?? ''));
  for (const name of named) if (!hashed.has(name)) problems.push(`panel screen "${name}" has no address in hashOf`);

  const app = read('apps/admin/src/app.tsx');
  const sections = [...(/const SECTIONS = \[([\s\S]*?)\] as const/u.exec(app)?.[1] ?? '').matchAll(/path: '([^']+)'/gu)].map((m) => m[1] ?? '');
  if (sections.length < 5) problems.push('the console lists too few sections: its list was not read');
  for (const section of sections) if (!(ADMIN_SECTIONS as readonly string[]).includes(section)) problems.push(`admin section "${section}" is not swept`);
  const routed = [...app.matchAll(/section === '([^']+)'/gu)].map((m) => m[1] ?? '');
  for (const section of routed) if (!sections.includes(section)) problems.push(`the console routes "${section}" but its menu does not list it`);
  const steps = [...read('apps/admin/src/screens/login.tsx').matchAll(/name: '([^']+)'/gu)].map((m) => m[1] ?? '');
  for (const step of new Set(steps)) if (!['password', 'code', 'codes'].includes(step)) problems.push(`admin sign-in step "${step}" is not swept`);

  const html = read('apps/web/index.html');
  const views = new Set([...html.matchAll(/id="view-([a-z-]+)"/gu)].map((m) => m[1] ?? ''));
  for (const view of views) if (!['dashboard', 'projects', 'sanono', 'editor'].includes(view)) problems.push(`nobel page view "${view}" is not swept`);
  const nobelSteps = new Set([...html.matchAll(/id="step-([a-z-]+)"/gu)].map((m) => m[1] ?? ''));
  for (const step of nobelSteps) if (!['credentials', 'recover', 'codes'].includes(step)) problems.push(`nobel page sign-in step "${step}" is not swept`);

  // The base theme is what every new store is drawn with; `boutique` and `restaurant` stay in the folder for the stores
  // already live on them and are no longer offered (design system section 5): their own tests draw them.
  for (const template of templatesOf('base')) if (TEMPLATE_PATH[template] === undefined) problems.push(`template "${template}" has no address in the sweep`);
  for (const theme of themeFolders()) if (!['base', 'boutique', 'restaurant'].includes(theme)) problems.push(`theme folder "${theme}" is not swept`);
  const themeTemplates = new Set(templatesOf('base'));
  for (const wanted of ['index', 'product', 'collection', 'cart', 'search', 'page', '404']) if (!themeTemplates.has(wanted)) problems.push(`no theme has the template "${wanted}"`);
  return problems;
}
