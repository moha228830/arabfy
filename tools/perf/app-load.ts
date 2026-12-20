// The m8 load test (spec 16): the whole program, `startApplication` in a process of its own, on the 500-product store, asked
// by this generator (another process) for the spec's scenarios: storefront pages, the cart, placing an order through the
// checkout, and the panel's lists. It writes the numbers to the report, labelled as a LOCAL measurement.
//
//   docker compose run --rm dev node tools/perf/app-load.ts --report docs/ops/load-report.md
//   options: --storefront-seconds 300 --seconds 60 --knee 100,150,200 --knee-seconds 20
//
// Creates the database `arabfy_perf_app` (dropping an old one) and drops it at the end. Nothing here asserts a number:
// the spec's targets are shown beside the measure and the reader judges them on the machine named in the report.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { z } from 'zod';
import { connectionConfig } from '../../src/kernel/db/config.ts';
import { runMigrations } from '../../src/kernel/db/migrate.ts';
import { runFlows, send, type FlowReport, type Recorder } from './flows.ts';
import { machineInfo, P95_LIMIT_MS, passes, PERF_HOST_HEADER, perfPaths } from './mix.ts';
import { runStep, sleep, type StepResult } from './open-loop.ts';
import { seedPerfStore } from './seed-store.ts';

const { values } = parseArgs({
  options: {
    report: { type: 'string' },
    'storefront-seconds': { type: 'string', default: '300' },
    seconds: { type: 'string', default: '60' },
    knee: { type: 'string', default: '100,150,200' },
    'knee-seconds': { type: 'string', default: '20' },
    'storefront-rate': { type: 'string', default: '50' },
    'cart-rate': { type: 'string', default: '20' },
    'order-rate': { type: 'string', default: '5' },
    'panel-rate': { type: 'string', default: '10' },
  },
});

const DATABASE = 'arabfy_perf_app';
const ADMIN = process.env['ARABFY_ADMIN_USER'] ?? 'postgres';
const CHECKOUT_HOST = 'checkout.stores.localhost';
const PLATFORM_HOST = 'arabfy.localhost';
const log = (line: string): void => console.log(`PERF ${line}`);

async function prepareDatabase(): Promise<void> {
  const maintenance = new pg.Client(connectionConfig(ADMIN, { database: 'postgres' }));
  await maintenance.connect();
  await maintenance.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
  await maintenance.query(`CREATE DATABASE "${DATABASE}"`);
  await maintenance.end();
  const inDatabase = new pg.Client(connectionConfig(ADMIN, { database: DATABASE }));
  await inDatabase.connect();
  await inDatabase.query(await readFile(fileURLToPath(new URL('../../db/bootstrap.sql', import.meta.url)), 'utf8'));
  await inDatabase.end();
  await runMigrations({ database: DATABASE });
  const pool = new pg.Pool({ ...connectionConfig(ADMIN, { database: DATABASE }), max: 2 });
  await seedPerfStore(pool);
  await pool.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");
  await pool.end();
}

async function dropDatabase(): Promise<void> {
  const maintenance = new pg.Client(connectionConfig(ADMIN, { database: 'postgres' }));
  await maintenance.connect();
  await maintenance.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
  await maintenance.end();
}

const Announced = z.object({ appPort: z.number(), storefrontPort: z.number(), token: z.string(), storeId: z.string(), zoneId: z.string(), variants: z.array(z.string()) });

interface Running {
  readonly child: ChildProcess;
  readonly appPort: number;
  readonly storefrontPort: number;
  readonly token: string;
  readonly storeId: string;
  readonly zoneId: string;
  readonly variants: readonly string[];
}

function startServer(): Promise<Running> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./app-server.ts', import.meta.url))], {
      env: { ...process.env, ARABFY_PERF_DB: DATABASE },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      if (process.env['PERF_DEBUG'] !== undefined) process.stderr.write(chunk);
      const line = buffer.split('\n').find((l) => l.startsWith('PERF app '));
      if (line === undefined) return;
      const info = Announced.parse(JSON.parse(line.slice('PERF app '.length)));
      resolve({ child, ...info });
    });
    child.once('exit', (code) => reject(new Error(`the program ended early with code ${String(code)}`)));
  });
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 2000 });

const form = (fields: Record<string, string>): string => new URLSearchParams(fields).toString();

function cartCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first?.split(';')[0] ?? '';
}

function fresh(n: number): { ip: string; phone: string } {
  return { ip: `10.${String(Math.floor(n / 65_536) % 256)}.${String(Math.floor(n / 256) % 256)}.${String(n % 256)}`, phone: `+97455${String(n % 1_000_000).padStart(6, '0')}` };
}

async function main(): Promise<void> {
  await prepareDatabase();
  const server = await startServer();
  const store = { host: '127.0.0.1', port: server.storefrontPort, hostHeader: PERF_HOST_HEADER };
  const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
  try {
    log(`machine ${JSON.stringify(machineInfo())}`);

    // 1. Storefront pages: the spec's number, then the steps above it for the highest rate the machine holds.
    const rate = Number(values['storefront-rate']);
    const target = { ...store, paths: perfPaths() };
    log(`storefront ${String(rate)}/s for ${values['storefront-seconds'] ?? ''}s`);
    const spec = await runStep(target, { rate, seconds: Number(values['storefront-seconds']), warmUpSeconds: 10, timeoutMs: 10_000 });
    const knee: StepResult[] = [];
    for (const stepRate of (values.knee ?? '').split(',').filter((s) => s !== '').map(Number)) {
      await sleep(8000);
      const result = await runStep(target, { rate: stepRate, seconds: Number(values['knee-seconds']), warmUpSeconds: 2, timeoutMs: 10_000 });
      knee.push(result);
      if (!passes(result)) break;
    }

    // 2. The cart: a shopper adds one item (a new cart each time).
    const seconds = Number(values.seconds);
    const cart = await runFlows('cart_add', { rate: Number(values['cart-rate']), seconds }, async (n, recorder: Recorder) => {
      const added = await send(agent, { ...store, method: 'POST', path: '/cart/add', headers: { ...FORM, accept: 'application/json', 'x-forwarded-for': fresh(n).ip }, body: form({ id: server.variants[n % server.variants.length] ?? '', quantity: '1' }) }, 10_000);
      recorder.record('cart_add', added, (s) => s === 200);
      return added.reply.status === 200;
    });

    // 3. Placing an order: cart, checkout start, and the form of the checkout page, each step timed.
    const orders = await runFlows('checkout_place', { rate: Number(values['order-rate']), seconds }, async (n, recorder: Recorder) => {
      const shopper = fresh(n);
      const added = await send(agent, { ...store, method: 'POST', path: '/cart/add', headers: { ...FORM, accept: 'application/json', 'x-forwarded-for': shopper.ip }, body: form({ id: server.variants[n % server.variants.length] ?? '', quantity: '1' }) }, 10_000);
      recorder.record('cart_add', added, (s) => s === 200);
      const cookie = cartCookie(added.reply.headers['set-cookie']);
      if (added.reply.status !== 200 || cookie === '') return false;
      const started = await send(agent, { ...store, method: 'POST', path: '/checkout', headers: { ...FORM, cookie, 'x-forwarded-for': shopper.ip }, body: '' }, 10_000);
      recorder.record('checkout_start', started, (s) => s === 303);
      const token = /\/c\/([A-Za-z0-9_-]+)/u.exec(started.reply.headers.location ?? '')?.[1];
      if (token === undefined) return false;
      const page = await send(agent, { host: '127.0.0.1', port: server.storefrontPort, hostHeader: CHECKOUT_HOST, method: 'GET', path: `/c/${token}?zone=${server.zoneId}&method=cod`, headers: { 'x-forwarded-for': shopper.ip } }, 10_000);
      recorder.record('checkout_page', page, (s) => s === 200);
      const seen = /name="seen_total" value="([0-9]+)"/u.exec(page.reply.body)?.[1];
      if (seen === undefined) return false;
      const placed = await send(
        agent,
        {
          host: '127.0.0.1',
          port: server.storefrontPort,
          hostHeader: CHECKOUT_HOST,
          method: 'POST',
          path: `/c/${token}`,
          headers: { ...FORM, 'x-forwarded-for': shopper.ip, 'idempotency-key': randomUUID() },
          body: form({ name: 'سعد', phone: shopper.phone, email: '', city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4', line2: '', notes: '', zone_id: server.zoneId, payment_method: 'cod', coupon: '', seen_total: seen }),
        },
        10_000,
      );
      recorder.record('order_place', placed, (s) => s === 303 && (placed.reply.headers.location ?? '').startsWith('/o/'));
      if (process.env['PERF_DEBUG'] !== undefined) log(`place ${String(placed.reply.status)} ${placed.reply.headers.location ?? ''} refused ${String(placed.reply.status)} ${placed.reply.body.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').slice(0, 300)}`);
      return placed.reply.status === 303;
    });

    // 4. The panel: the lists a merchant opens, with a session, on the platform host.
    const auth = { authorization: `Bearer ${server.token}` };
    const panelCall = (path: string): Parameters<typeof send>[1] => ({ host: '127.0.0.1', port: server.appPort, hostHeader: PLATFORM_HOST, method: 'GET', path, headers: auth });
    const panel = await runFlows('panel_lists', { rate: Number(values['panel-rate']), seconds }, async (_n, recorder: Recorder) => {
      const products = await send(agent, panelCall(`/v1/stores/${server.storeId}/catalog/products?limit=50`), 10_000);
      recorder.record('products_list', products, (s) => s === 200);
      const list = await send(agent, panelCall(`/v1/stores/${server.storeId}/sales/orders?limit=50`), 10_000);
      recorder.record('orders_list', list, (s) => s === 200);
      return products.reply.status === 200 && list.reply.status === 200;
    });

    const result = { finishedAt: new Date().toISOString(), machine: machineInfo(), storefront: { spec, knee }, flows: [cart, orders, panel] };
    log(`result ${JSON.stringify(result)}`);
    if (values.report !== undefined) await writeFile(values.report, reportText(result), 'utf8');
  } finally {
    agent.destroy();
    server.child.kill('SIGTERM');
    await new Promise((resolve) => server.child.once('exit', resolve));
    await dropDatabase();
  }
}

interface Result {
  readonly finishedAt: string;
  readonly machine: Record<string, unknown>;
  readonly storefront: { readonly spec: StepResult; readonly knee: readonly StepResult[] };
  readonly flows: readonly FlowReport[];
}

const ms = (value: number): string => String(value);

function step(name: string, f: FlowReport, key: string, target: string): string {
  const s = f.steps[key];
  return s === undefined ? '' : `| ${name} | ${String(f.rate)} | ${String(s.n)} | ${ms(s.p50Ms)} | ${ms(s.p95Ms)} | ${ms(s.p99Ms)} | ${String(s.errors)} | ${target} |\n`;
}

function reportText(r: Result): string {
  const [cart, orders, panel] = r.flows;
  const sp = r.storefront.spec;
  const highest = [sp, ...r.storefront.knee].filter(passes).map((s) => s.rate).at(-1);
  const kneeRows = [sp, ...r.storefront.knee].map((s) => `| ${String(s.rate)} | ${String(s.sent)} | ${ms(s.all.p50Ms)} | ${ms(s.all.p95Ms)} | ${ms(s.all.p99Ms)} | ${String(s.errors)} | ${passes(s) ? 'نعم' : 'لا'} |`).join('\n');
  return `# تقرير اختبار الحمل (م8)

> **هذه أرقام جهاز محلي، وليست أرقام الإنتاج.** قيست داخل حاوية Docker على جهاز المطوّر، والخادم وقاعدة البيانات ومولّد الحمل تتشارك الجهاز نفسه (المولّد في عملية مستقلة). أرقام الخادم الحقيقي تُقاس بعد النشر بالأمر نفسه، ويُحدَّث القسم 16 من المواصفات بها.

## الجهاز والشروط

- المعالج: ${String(r.machine['cpuModel'])}، ${String(r.machine['cpuCount'])} معالجًا منطقيًا، والذاكرة ${String(r.machine['memoryGiB'])} غ.ب، وNode ${String(r.machine['node'])}.
- البرنامج كاملًا: \`startApplication\` (المنفذان، واللوحة، والدفع، والطلبات، والمؤقّتات الخلفية) في عملية واحدة، وPostgres 17 في حاوية أخرى.
- المتجر: 500 منتج في مجموعة واحدة، وثيم الأساس. الزبائن يبدؤون من عناوين مختلفة (\`X-Forwarded-For\`) وهواتف مختلفة، فلا يضرب القياسُ سقفَ الطلبات لكل عنوان.
- الحمل مفتوح (open loop): الطلبات تنطلق بمعدّل ثابت أيًّا كانت سرعة الرد، والزمن يُحسب من لحظة الإرسال المقرَّرة (القسم 16). الأرقام بالملّي ثانية.
- الجهاز كان مشغولًا بأعمال أخرى أثناء القياس (اختبارات ومتصفحات لأعمال متوازية)، فالأرقام أسوأ مما يعطيه جهاز خالٍ، وتتغيّر من تشغيل لآخر. لا يُبنى عليها حكم نهائي، وهدفها أن تكون خطّ أساس يُقارَن به الخادم الحقيقي.
- التاريخ: ${r.finishedAt}.
- الأمر: \`docker compose run --rm dev node tools/perf/app-load.ts --report docs/ops/load-report.md\`

## صفحات المتجر من الخادم (الهدف: p95 أقل من ${String(P95_LIMIT_MS)})

الخليط: ثلث للرئيسية وثلث لصفحة المجموعة وثلث لصفحة المنتج. الصف الأول هو شرط القياس في القسم 16 (${String(sp.rate)} طلبًا في الثانية لمدة ${String(sp.seconds)} ثانية)، وما بعده يرفع المعدّل لمعرفة الأقصى.

| المعدّل (طلب/ث) | الطلبات | p50 | p95 | p99 | أخطاء | p95 تحت الحد وبلا أخطاء |
| --- | --- | --- | --- | --- | --- | --- |
${kneeRows}

أقصى معدّل مرّ بالشرط على هذا الجهاز: **${highest === undefined ? 'لا شيء' : String(highest)} طلبًا في الثانية**.

## السلة والطلب ولوحة التاجر

| المشهد | المعدّل (وصول/ث) | العدد | p50 | p95 | p99 | أخطاء | الهدف |
| --- | --- | --- | --- | --- | --- | --- | --- |
${cart === undefined ? '' : step('إضافة للسلة', cart, 'cart_add', 'لا هدف في المواصفات')}${orders === undefined ? '' : step('بدء الدفع (POST /checkout)', orders, 'checkout_start', 'لا هدف في المواصفات')}${orders === undefined ? '' : step('صفحة الدفع (GET /c/:token)', orders, 'checkout_page', 'لا هدف في المواصفات')}${orders === undefined ? '' : step('**إنشاء الطلب** (POST /c/:token)', orders, 'order_place', 'p95 أقل من 400')}${panel === undefined ? '' : step('قائمة منتجات اللوحة (50)', panel, 'products_list', 'p95 أقل من 300')}${panel === undefined ? '' : step('قائمة طلبات اللوحة (50)', panel, 'orders_list', 'p95 أقل من 300')}

- في مشهد الطلب يمرّ كل وافد بأربعة طلبات (إضافة للسلة، ثم بدء الدفع، ثم فتح صفحة الدفع، ثم إرسال النموذج)، وكل طلب يُقاس وحده. الأرقام هنا زمن الطلب نفسه، لا زمن الانتظار قبل إرساله.
- أكبر تأخّر للمولّد عن لحظة الإرسال المقرّرة: ${String(Math.max(...r.flows.map((f) => f.generatorLagMaxMs), r.storefront.spec.generatorLagMaxMs))} ملّي ثانية. رقم كبير يعني أن المولّد هو الحدّ لا الخادم.
- عدد الوافدين الذين فشلوا في إتمام المشهد: السلة ${String(cart?.flowsFailed ?? 0)}، الطلب ${String(orders?.flowsFailed ?? 0)}، اللوحة ${String(panel?.flowsFailed ?? 0)}.

## ما لم يُقَس هنا

- صفحة المتجر من الكاش (الهدف p95 أقل من 50): لم تُقَس هنا لأن الكاش الحقيقي يقف أمام الخادم (الشبكة أو الوسيط)، فتُقاس بعد اختيار المالك لخدمة CDN.
- مهلة قتل العرض الواحد (ثانيتان): ليست من الحمل: يفرضها اختبار الثيمات نفسه.
- أي رقم على الخادم الذي سيختاره المالك: يُعاد القياس عليه بالأمر أعلاه قبل الإطلاق.
`;
}

await main();
