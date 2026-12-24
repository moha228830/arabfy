// The m8 load test (spec 16): the whole program, `startApplication` in a process of its own, on the 500-product store, asked
// by this generator (another process) for the spec's scenarios: storefront pages, the cart, placing an order through the
// checkout, and the panel's lists. It writes the numbers to the report, labelled as a LOCAL measurement.
//
//   docker compose run --rm dev node tools/perf/app-load.ts --report docs/ops/load-report.md
//   options: --storefront-seconds 300 --seconds 60 --knee 100,150,200 --knee-seconds 20
//
// Creates the database `arabfy_perf_app` (dropping an old one) and drops it at the end. Nothing here asserts a number:
// the spec's targets are shown beside the measure and the reader judges them on the machine named in the report.
import { writeFile } from 'node:fs/promises';
import http from 'node:http';
import { parseArgs } from 'node:util';
import { dropDatabase, prepareDatabase, startServer, stopServer } from './app-fixture.ts';
import { runFlows, send, type FlowReport, type Recorder } from './flows.ts';
import { machineInfo, P95_LIMIT_MS, passes, PERF_HOST_HEADER, perfPaths } from './mix.ts';
import { runStep, sleep, type StepResult } from './open-loop.ts';
import { FORM, form, fresh, placeOrder } from './order-flow.ts';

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
const PLATFORM_HOST = 'arabfy.localhost';
const log = (line: string): void => console.log(`PERF ${line}`);

const agent = new http.Agent({ keepAlive: true, maxSockets: 2000 });

async function main(): Promise<void> {
  await prepareDatabase(DATABASE);
  const server = await startServer({ database: DATABASE });
  const store = { host: '127.0.0.1', port: server.storefrontPort, hostHeader: PERF_HOST_HEADER };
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
      return placeOrder(agent, { ...server, port: server.storefrontPort }, n, recorder);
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
    await stopServer(server);
    await dropDatabase(DATABASE);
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
