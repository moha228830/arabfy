// The environment reference of docs/ops/env.md, generated from the program's own settings (src/config.ts), so it cannot
// drift from them: test/ops/env-reference.test.ts fails when the file is not what this prints.
//
//   docker compose run --rm dev node tools/ops/env-reference.ts        (writes docs/ops/env.md)
//
// It reads the TEXT of the `Env` schema (name, default, optional, the doc comment above it), and adds the few variables the
// database kernel and the studio read outside it, which are listed below by hand and checked by the same test.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface EnvVariable {
  readonly name: string;
  readonly kind: string;
  readonly default: string | undefined;
  readonly optional: boolean;
  readonly doc: string;
}

/** Read outside src/config.ts: by the database kernel (pg's own PG* names and the role passwords) and the studio. */
export const OUTSIDE_CONFIG: readonly { readonly name: string; readonly doc: string; readonly required: string }[] = [
  { name: 'PGHOST', doc: 'Postgres address (the standard libpq variable).', required: 'نعم' },
  { name: 'PGPORT', doc: 'Postgres port.', required: 'لا (5432)' },
  { name: 'PGHOST_DIRECT', doc: 'Postgres address for what cannot go through a pooler (migrations, theme render sessions, listeners). Set it when PGHOST is PgBouncer in transaction mode; default PGHOST.', required: 'خلف PgBouncer' },
  { name: 'PGPORT_DIRECT', doc: 'Its port (default PGPORT).', required: 'لا' },
  { name: 'PGDATABASE', doc: 'The program database.', required: 'نعم' },
  { name: 'PGSSLMODE', doc: 'TLS to Postgres, when it is not on the same private network.', required: 'لا' },
  { name: 'ARABFY_APP_PASSWORD', doc: 'Password of the arabfy_app role (every use case).', required: 'نعم' },
  { name: 'ARABFY_PLATFORM_PASSWORD', doc: 'Password of the arabfy_platform role (cross-store reads, read only).', required: 'نعم' },
  { name: 'ARABFY_RENDER_PASSWORD', doc: 'Password of the arabfy_render role (theme render threads).', required: 'نعم' },
  { name: 'ARABFY_MIGRATOR_PASSWORD', doc: 'Password of the arabfy_migrator role, for the one-off tools only: the program refuses to start while it holds it.', required: 'عند الترحيل' },
  { name: 'ARABFY_ADMIN_USER', doc: 'The database superuser for pnpm admin:promote and the bootstrap.', required: 'عند التهيئة' },
  { name: 'ARABFY_ADMIN_PASSWORD', doc: 'Its password, for the one-off tools only: the program refuses to start while it holds it.', required: 'عند التهيئة' },
  { name: 'ARABFY_WORKSHOP_IMAGE', doc: 'The workshop image the studio starts (default arabfy-workshop:dev).', required: 'لا' },
  { name: 'ARABFY_EXTRACT_IMAGE', doc: 'The file-extraction image (default arabfy-extract:dev).', required: 'لا' },
];

/** What the source says about each variable of the `Env` schema. */
export function readEnvSchema(source: string): EnvVariable[] {
  const start = source.indexOf('const Env = z.object({');
  const end = source.indexOf('\n});', start);
  if (start === -1 || end === -1) throw new Error('the Env schema was not found in config.ts');
  const lines = source.slice(start, end).split('\n').slice(1);
  const variables: EnvVariable[] = [];
  let doc = '';
  let block: string[] = [];
  let current: { name: string; doc: string } | undefined;
  const flush = (): void => {
    if (current === undefined) return;
    const text = block.join('\n');
    const def = /\.default\(([^)]*)\)/u.exec(text)?.[1]?.replaceAll("'", '');
    variables.push({
      name: current.name,
      kind: /^\s*[A-Z0-9_]+:\s*(\w+)/u.exec(block[0] ?? '')?.[1] ?? '',
      default: def,
      optional: /\.optional\(\)/u.test(text) || /^\s*[A-Z0-9_]+:\s*z\s*$/u.test(block[0] ?? ''),
      doc: current.doc,
    });
    current = undefined;
    block = [];
  };
  for (const line of lines) {
    const comment = /^\s*\/\*\*\s*(.*?)\s*\*\/\s*$/u.exec(line);
    if (comment !== null) {
      flush();
      doc = comment[1] ?? '';
      continue;
    }
    const variable = /^ {2}([A-Z][A-Z0-9_]*):\s/u.exec(line);
    if (variable !== null) {
      flush();
      current = { name: variable[1] ?? '', doc };
      doc = '';
      block = [line];
    } else if (current !== undefined) block.push(line);
  }
  flush();
  return variables;
}

const MEANING: Readonly<Record<string, string>> = {
  PLATFORM_DOMAIN: 'نطاق المنصة (الصفحة واللوحة)، وadmin.<النطاق> للمدير. قرار المالك.',
  STORES_DOMAIN: 'نطاق المتاجر: <المتجر>.<النطاق> وcheckout.<النطاق>. قرار المالك.',
  PUBLIC_SCHEME: 'https في الإنتاج دائمًا.',
  PUBLIC_PORT: 'المنفذ العام إن لم يكن 443/80.',
  CORE_ADDRESS: 'عنوان البرنامج على الشبكة الداخلية (core). لا يُقبل عنوان عام.',
  WORKSHOP_ADDRESS: 'عنوان الورشة: المرحّل وباب الأدوات فقط.',
  APP_PORT: 'منفذ المنصة (اللوحة والواجهات).',
  STOREFRONT_PORT: 'منفذ واجهة المتاجر.',
  RELAY_PORT: 'منفذ مرحّل النماذج (للورشة فقط).',
  TOOLS_PORT: 'منفذ باب الأدوات (للورشة فقط).',
  WORKSHOP_PROVIDER: 'docker للتطوير والاختبار فقط (يمنح البرنامج التحكم بـ Docker على الخادم). في الإنتاج المشترك مع منتج آخر: e2b دائمًا، ومعه المتغيرات الأربعة الآتية، وإلا لا يبدأ البرنامج. شرح البناء والمفاتيح: docs/ops/e2b.md.',
  WORKSHOP_GATEWAY_PORT: 'منفذ بوابة الورشة (مع e2b فقط): يوجّه إليه الوسيط العكسي المسار /_workshop/ على نطاق المنصة. يربط على عنوان core ولا يُفتح خارج الوسيط.',
  E2B_API_KEY: 'سر. مفتاح حساب E2B؛ للبرنامج وحده ولا يوضع في أي صندوق.',
  E2B_WORKSHOP_TEMPLATE: 'اسم قالب E2B لورشة البناء (يُبنى من e2b/workshop).',
  E2B_EXTRACT_TEMPLATE: 'اسم قالب E2B لورشة استخراج الملفات (يُبنى من e2b/extract، وصندوقه بلا إنترنت).',
  WORKSHOP_PUBLIC_BASE_URL: 'عنوان المنصة العام الذي يصله الصندوق (https://نطاق-المنصة، بلا مسار). ليس نطاق متجر ولا admin.',
  OPENROUTER_API_KEY: 'سر. مع OPENROUTER_MODEL وFAL_API_KEY معًا أو لا شيء: بلا الثلاثة لا يعمل الاستوديو.',
  OPENROUTER_MODEL: 'النموذج المثبَّت للبناء.',
  OPENROUTER_BASE_URL: 'عنوان OpenRouter.',
  FAL_API_KEY: 'سر. مزوّد الصور.',
  JOB_CAP_USD: 'سقف كلفة المهمة الواحدة بالدولار.',
  ACCOUNT_MONTHLY_CAP_USD: 'سقف الحساب الشهري بالدولار.',
  PLATFORM_DAILY_CAP_USD: 'سقف المنصة اليومي بالدولار (القاطع). التنبيه عند 80%.',
  NODE_ENV: 'production في الإنتاج: يمنع بدائل الاختبار، ويوجب SOURCE_SALT.',
  SOURCE_SALT: 'سر، 16 حرفًا فأكثر. يلزم في الإنتاج. تغييره يفصل ما بُني على قيمته السابقة، فلا يُغيَّر بلا سبب.',
  SAMPLE_MEDIA: '0 في الإنتاج.',
  MEDIA_DIR: 'مجلد الصور والخطوط المرفوعة: يجب أن يكون على قرص دائم ويدخل في النسخ الاحتياطي.',
  MEDIA_BACKEND: 'disk (الافتراضي) للتطوير على جهاز واحد: يستعمل MEDIA_DIR. s3 للإنتاج بأكثر من نسخة: الصور وما يُشتق منها في سلّة S3 واحدة يراها كل النسخ (Cloudflare R2 في الإنتاج، MinIO في التطوير)، وتلزم معه S3_ENDPOINT وS3_BUCKET وS3_ACCESS_KEY_ID وS3_SECRET_ACCESS_KEY وإلا لا يبدأ البرنامج. نقل الملفات الموجودة: node src/modules/media/infra/object-store-migrate-cli.ts.',
  S3_ENDPOINT: 'عنوان خدمة S3، https في الإنتاج (R2: https://<الحساب>.r2.cloudflarestorage.com).',
  S3_REGION: 'auto مع R2؛ المنطقة الفعلية مع غيره.',
  S3_BUCKET: 'اسم السلّة. تُنشأ قبل التشغيل؛ لا ينشئها البرنامج.',
  S3_ACCESS_KEY_ID: 'سر. يكفيه الاطلاع والكتابة والحذف على هذه السلّة وحدها.',
  S3_SECRET_ACCESS_KEY: 'سر. لا يُكتب في سجل ولا في رسالة خطأ.',
  S3_FORCE_PATH_STYLE: 'true مع MinIO (السلّة في المسار)، false مع R2.',
  MAIL_TRANSPORT: 'log (الافتراضي) يكتب لمن كان البريد ولا يرسل شيئًا؛ http يرسل إلى MAIL_URL. مفتاح واحد يحرّك بريد الهوية والإشعارات ونماذج المتاجر. مع http تلزم MAIL_URL وMAIL_KEY وMAIL_FROM وإلا لا يبدأ البرنامج.',
  MAIL_URL: 'عنوان واجهة البريد، https فقط وبلا اسم مستخدم أو كلمة سر فيه. نفس صيغة مرسل سويحا: POST بـJSON {from,to,subject,text} ومفتاح Bearer.',
  MAIL_KEY: 'سر. مفتاح مزوّد البريد، ويُفضَّل مفتاح خاص بعربفاي. لا يُكتب في سجل ولا في رسالة خطأ.',
  MAIL_FROM: 'صندوق بريد واحد يُرسَل منه، مثل no-reply@example.com: بلا اسم عرض وبلا قائمة.',
  INDEXING: 'on (الافتراضي). off للتجربة المغلقة: كل صفحة تجيب X-Robots-Tag: noindex, nofollow، وrobots.txt يمنع كل شيء.',
  TRUST_PROXY: 'عناوين الوسيط العكسي (CIDR)، مفصولة بفاصلة. بلا قيمة لا يُصدَّق X-Forwarded-For. لا true ولا شبكة الجميع. يلزم ضبطه في الإنتاج خلف وسيط: منه يُؤخذ عنوان الزبون في حدود الدخول وحدّ الطلبات (ORD-16: خمسة في الساعة لكل جهاز، أي العنوان مع الجوال، وثلاثون للعنوان الواحد)، وبدونه يرى الخادم عنوان الوسيط لكل الزبائن.',
};

export function envReference(source: string): string {
  const rows = readEnvSchema(source).map((v) => {
    const required = v.default === undefined && !v.optional ? 'نعم' : 'لا';
    const note = MEANING[v.name] ?? '';
    return `| \`${v.name}\` | ${v.kind} | ${v.default === undefined ? '-' : `\`${v.default}\``} | ${required} | ${note}${v.doc === '' ? '' : ` (${v.doc.replaceAll('|', '/')})`} |`;
  });
  const outside = OUTSIDE_CONFIG.map((v) => `| \`${v.name}\` | ${v.required} | ${v.doc} |`);
  return `# مرجع متغيرات البيئة

> مولَّد من \`src/config.ts\` بالأمر \`node tools/ops/env-reference.ts\`، ويفشل \`test/ops/env-reference.test.ts\` إن اختلف عنه. لا يُعدَّل باليد. الأسرار (المكتوبة "سر") لا توضع في ملف داخل المستودع: تُحقن من مدير الأسرار أو من ملف \`.env\` خارج المستودع بصلاحية 600.

## إعدادات البرنامج (\`src/config.ts\`)

| الاسم | النوع | الافتراضي | مطلوب | المعنى |
| --- | --- | --- | --- | --- |
${rows.join('\n')}

## متغيرات يقرؤها غير \`config.ts\`

| الاسم | مطلوب | المعنى |
| --- | --- | --- |
${outside.join('\n')}
`;
}

if (import.meta.main) {
  const root = new URL('../../', import.meta.url);
  const text = envReference(readFileSync(fileURLToPath(new URL('src/config.ts', root)), 'utf8'));
  writeFileSync(fileURLToPath(new URL('docs/ops/env.md', root)), text, 'utf8');
  console.log('docs/ops/env.md written');
}
