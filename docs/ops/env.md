# مرجع متغيرات البيئة

> مولَّد من `src/config.ts` بالأمر `node tools/ops/env-reference.ts`، ويفشل `test/ops/env-reference.test.ts` إن اختلف عنه. لا يُعدَّل باليد. الأسرار (المكتوبة "سر") لا توضع في ملف داخل المستودع: تُحقن من مدير الأسرار أو من ملف `.env` خارج المستودع بصلاحية 600.

## إعدادات البرنامج (`src/config.ts`)

| الاسم | النوع | الافتراضي | مطلوب | المعنى |
| --- | --- | --- | --- | --- |
| `PLATFORM_DOMAIN` | text | `arabfy.localhost` | لا | نطاق المنصة (الصفحة واللوحة)، وadmin.<النطاق> للمدير. قرار المالك. |
| `STORES_DOMAIN` | text | `stores.localhost` | لا | نطاق المتاجر: <المتجر>.<النطاق> وcheckout.<النطاق>. قرار المالك. |
| `PUBLIC_SCHEME` | z | `https` | لا | https في الإنتاج دائمًا. |
| `PUBLIC_PORT` | port | - | لا | المنفذ العام إن لم يكن 443/80. |
| `CORE_ADDRESS` | text | `127.0.0.1` | لا | عنوان البرنامج على الشبكة الداخلية (core). لا يُقبل عنوان عام. (The program's address on the core network, or loopback. Never a wildcard.) |
| `WORKSHOP_ADDRESS` | text | `127.0.0.1` | لا | عنوان الورشة: المرحّل وباب الأدوات فقط. (The program's address on the workshop network. Only the relay and the tool door bind it.) |
| `APP_PORT` | port | `8080` | لا | منفذ المنصة (اللوحة والواجهات). |
| `STOREFRONT_PORT` | port | `8081` | لا | منفذ واجهة المتاجر. |
| `RELAY_PORT` | port | `8090` | لا | منفذ مرحّل النماذج (للورشة فقط). |
| `TOOLS_PORT` | port | `8091` | لا | منفذ باب الأدوات (للورشة فقط). |
| `OPENROUTER_API_KEY` | text | - | لا | سر. مع OPENROUTER_MODEL وFAL_API_KEY معًا أو لا شيء: بلا الثلاثة لا يعمل الاستوديو. |
| `OPENROUTER_MODEL` | text | - | لا | النموذج المثبَّت للبناء. |
| `OPENROUTER_BASE_URL` | z | `https://openrouter.ai/api/v1` | لا | عنوان OpenRouter. |
| `FAL_API_KEY` | text | - | لا | سر. مزوّد الصور. |
| `JOB_CAP_USD` | usd | `2` | لا | سقف كلفة المهمة الواحدة بالدولار. |
| `ACCOUNT_MONTHLY_CAP_USD` | usd | `60` | لا | سقف الحساب الشهري بالدولار. |
| `PLATFORM_DAILY_CAP_USD` | usd | `1000` | لا | سقف المنصة اليومي بالدولار (القاطع). التنبيه عند 80%. |
| `NODE_ENV` | z | - | لا | production في الإنتاج: يمنع بدائل الاختبار، ويوجب SOURCE_SALT. (Settings that read differently in production. Only `production` changes anything.) |
| `SOURCE_SALT` | z | - | لا | سر، 16 حرفًا فأكثر. يلزم في الإنتاج. تغييره يفصل ما بُني على قيمته السابقة، فلا يُغيَّر بلا سبب. (Keeps the hash of a requester's address from being a lookup table of addresses (spec 13.3). Required in production.) |
| `SAMPLE_MEDIA` | z | `0` | لا | 0 في الإنتاج. (Serve the sample store's pictures (development only).) |
| `MEDIA_DIR` | text | `./var/media` | لا | مجلد الصور والخطوط المرفوعة: يجب أن يكون على قرص دائم ويدخل في النسخ الاحتياطي. (The folder uploaded pictures and fonts are kept in (spec 4.1). Relative paths are from the working directory.) |
| `MAIL_TRANSPORT` | z | `log` | لا | log فقط حتى يختار المالك مزوّد البريد. (How confirmation mail leaves the program. Only 'log' exists until the mail provider lands (m7).) |
| `STORE_RENDERS_PER_SECOND` | z | `60` | لا |  (How many pages one store may have rendered per second before ITS visitors are told to wait (spec 16, fair use). Pages the page cache answers are not counted.) |
| `TRUST_PROXY` | z | - | لا | عناوين الوسيط العكسي (CIDR)، مفصولة بفاصلة. بلا قيمة لا يُصدَّق X-Forwarded-For. لا true ولا شبكة الجميع. يلزم ضبطه في الإنتاج خلف وسيط: منه يُؤخذ عنوان الزبون في حدود الدخول وحدّ الطلبات (ORD-16: خمسة في الساعة لكل جهاز، أي العنوان مع الجوال، وثلاثون للعنوان الواحد)، وبدونه يرى الخادم عنوان الوسيط لكل الزبائن. |

## متغيرات يقرؤها غير `config.ts`

| الاسم | مطلوب | المعنى |
| --- | --- | --- |
| `PGHOST` | نعم | Postgres address (the standard libpq variable). |
| `PGPORT` | لا (5432) | Postgres port. |
| `PGDATABASE` | نعم | The program database. |
| `PGSSLMODE` | لا | TLS to Postgres, when it is not on the same private network. |
| `ARABFY_APP_PASSWORD` | نعم | Password of the arabfy_app role (every use case). |
| `ARABFY_PLATFORM_PASSWORD` | نعم | Password of the arabfy_platform role (cross-store reads, read only). |
| `ARABFY_RENDER_PASSWORD` | نعم | Password of the arabfy_render role (theme render threads). |
| `ARABFY_MIGRATOR_PASSWORD` | عند الترحيل | Password of the arabfy_migrator role (migrations only: the program does not use it). |
| `ARABFY_ADMIN_USER` | عند التهيئة | The database superuser for pnpm admin:promote and the bootstrap. |
| `ARABFY_ADMIN_PASSWORD` | عند التهيئة | Its password. |
| `ARABFY_WORKSHOP_IMAGE` | لا | The workshop image the studio starts (default arabfy-workshop:dev). |
| `ARABFY_EXTRACT_IMAGE` | لا | The file-extraction image (default arabfy-extract:dev). |
