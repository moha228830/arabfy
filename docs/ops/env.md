# مرجع متغيرات البيئة

> مولَّد من `src/config.ts` بالأمر `node tools/ops/env-reference.ts`، ويفشل `test/ops/env-reference.test.ts` إن اختلف عنه. لا يُعدَّل باليد. الأسرار (المكتوبة "سر") لا توضع في ملف داخل المستودع: تُحقن من مدير الأسرار أو من ملف `.env` خارج المستودع بصلاحية 600.

## إعدادات البرنامج (`src/config.ts`)

| الاسم | النوع | الافتراضي | مطلوب | المعنى |
| --- | --- | --- | --- | --- |
| `ARABFY_ROLE` | z | `all` | لا |  (Which part of the program this process runs (see ROLES). The default runs everything: the trial and the tests.) |
| `ARABFY_INSTANCE` | text | - | لا |  (Names this copy in the database's connection list, the logs and the lease table. Default the host name.) |
| `ARABFY_DRAIN_MS` | z | `10000` | لا |  (After SIGTERM the program says it is not ready, waits this long for the balancer to stop sending, then closes.) |
| `ARABFY_FORCE_EXIT_MS` | z | `30000` | لا |  (After SIGTERM the process exits at the latest after this long, whatever is still running (spec 18.1: 30 s).) |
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
| `METRICS_PORT` | port | - | لا |  (The internal port /metrics answers on (spec 18.1). Never a public listener: the proxy does not forward it. Absent: no metrics listener.) |
| `WORKSHOP_PROVIDER` | z | `docker` | لا | docker للتطوير والاختبار فقط (يمنح البرنامج التحكم بـ Docker على الخادم). في الإنتاج المشترك مع منتج آخر: e2b دائمًا، ومعه المتغيرات الأربعة الآتية، وإلا لا يبدأ البرنامج. شرح البناء والمفاتيح: docs/ops/e2b.md. (Where the build workshops and the file-extraction workshops run: a local Docker container, or an E2B sandbox (spec 4.3, 5.4).) |
| `WORKSHOP_GATEWAY_PORT` | port | `8092` | لا | منفذ بوابة الورشة (مع e2b فقط): يوجّه إليه الوسيط العكسي المسار /_workshop/ على نطاق المنصة. يربط على عنوان core ولا يُفتح خارج الوسيط. (With e2b: the listener the reverse proxy forwards https://<platform host>/_workshop/ to, so a sandbox on the internet reaches the relay and the tool door. Bound to the core address.) |
| `E2B_API_KEY` | text | - | لا | سر. مفتاح حساب E2B؛ للبرنامج وحده ولا يوضع في أي صندوق. (The E2B account's key, for the program only; never placed in a sandbox. Required with e2b.) |
| `E2B_WORKSHOP_TEMPLATE` | text | - | لا | اسم قالب E2B لورشة البناء (يُبنى من e2b/workshop). (The E2B template of the build workshop (e2b/workshop). Required with e2b.) |
| `E2B_EXTRACT_TEMPLATE` | text | - | لا | اسم قالب E2B لورشة استخراج الملفات (يُبنى من e2b/extract، وصندوقه بلا إنترنت). (The E2B template of the extraction workshop (e2b/extract). Required with e2b.) |
| `WORKSHOP_PUBLIC_BASE_URL` | text | - | لا | عنوان المنصة العام الذي يصله الصندوق (https://نطاق-المنصة، بلا مسار). ليس نطاق متجر ولا admin. (The platform's public https origin the sandboxes reach the doors at, e.g. https://arabfy.example. No path. Required with e2b.) |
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
| `MEDIA_BACKEND` | z | `disk` | لا | disk (الافتراضي) للتطوير على جهاز واحد: يستعمل MEDIA_DIR. s3 للإنتاج بأكثر من نسخة: الصور وما يُشتق منها في سلّة S3 واحدة يراها كل النسخ (Cloudflare R2 في الإنتاج، MinIO في التطوير)، وتلزم معه S3_ENDPOINT وS3_BUCKET وS3_ACCESS_KEY_ID وS3_SECRET_ACCESS_KEY وإلا لا يبدأ البرنامج. نقل الملفات الموجودة: node src/modules/media/infra/object-store-migrate-cli.ts. (Where pictures and fonts are kept: `disk` (MEDIA_DIR, one machine, development) or `s3` (an S3-compatible bucket every instance shares; spec 18.1).) |
| `S3_ENDPOINT` | z | - | لا | عنوان خدمة S3، https في الإنتاج (R2: https://<الحساب>.r2.cloudflarestorage.com). (With s3: the service's endpoint, e.g. https://<account>.r2.cloudflarestorage.com or http://minio:9000.) |
| `S3_REGION` | text | `auto` | لا | auto مع R2؛ المنطقة الفعلية مع غيره. |
| `S3_BUCKET` | text | - | لا | اسم السلّة. تُنشأ قبل التشغيل؛ لا ينشئها البرنامج. |
| `S3_ACCESS_KEY_ID` | text | - | لا | سر. يكفيه الاطلاع والكتابة والحذف على هذه السلّة وحدها. (With s3: the access key id.) |
| `S3_SECRET_ACCESS_KEY` | text | - | لا | سر. لا يُكتب في سجل ولا في رسالة خطأ. (With s3: the secret key. Never logged.) |
| `S3_FORCE_PATH_STYLE` | z | `false` | لا | true مع MinIO (السلّة في المسار)، false مع R2. (`true` for MinIO (the bucket in the path); `false` for R2.) |
| `MAIL_TRANSPORT` | z | `log` | لا | log (الافتراضي) يكتب لمن كان البريد ولا يرسل شيئًا؛ http يرسل إلى MAIL_URL. مفتاح واحد يحرّك بريد الهوية والإشعارات ونماذج المتاجر. مع http تلزم MAIL_URL وMAIL_KEY وMAIL_FROM وإلا لا يبدأ البرنامج. (How mail leaves the program (identity, notifications and the stores' form notices all use it): `log` writes who it was for and delivers nothing; `http` posts to MAIL_URL.) |
| `MAIL_URL` | z | - | لا | عنوان واجهة البريد، https فقط وبلا اسم مستخدم أو كلمة سر فيه. نفس صيغة مرسل سويحا: POST بـJSON {from,to,subject,text} ومفتاح Bearer. (The provider's endpoint when MAIL_TRANSPORT=http: https, no user or password in it.) |
| `MAIL_KEY` | z | - | لا | سر. مفتاح مزوّد البريد، ويُفضَّل مفتاح خاص بعربفاي. لا يُكتب في سجل ولا في رسالة خطأ. (The provider's key (a secret), sent as a bearer token. Use a key of this program's own.) |
| `MAIL_FROM` | z | - | لا | صندوق بريد واحد يُرسَل منه، مثل no-reply@example.com: بلا اسم عرض وبلا قائمة. (The one mailbox mail is sent from, for example no-reply@example.com: no name, no list.) |
| `SECRETS_KEYS` | z | - | لا |  (The keys that seal the secrets stores give the platform (SEC-16), as `id:base64` pairs of 32-byte keys separated by commas, kept outside the database. Never logged. Several during a rotation. Needs SECRETS_ACTIVE_KEY_ID.) |
| `SECRETS_ACTIVE_KEY_ID` | z | - | لا |  (The id, in SECRETS_KEYS, of the key that seals new values; the others only open older ones.) |
| `INDEXING` | z | `on` | لا | on (الافتراضي). off للتجربة المغلقة: كل صفحة تجيب X-Robots-Tag: noindex, nofollow، وrobots.txt يمنع كل شيء. (`off` on the closed trial: every page answers noindex, nofollow and /robots.txt disallows all.) |
| `STORE_RENDERS_PER_SECOND` | z | `60` | لا |  (How many pages one store may have rendered per second before ITS visitors are told to wait (spec 16, fair use). Pages the page cache answers are not counted.) |
| `TRUST_PROXY` | z | - | لا | عناوين الوسيط العكسي (CIDR)، مفصولة بفاصلة. بلا قيمة لا يُصدَّق X-Forwarded-For. لا true ولا شبكة الجميع. يلزم ضبطه في الإنتاج خلف وسيط: منه يُؤخذ عنوان الزبون في حدود الدخول وحدّ الطلبات (ORD-16: خمسة في الساعة لكل جهاز، أي العنوان مع الجوال، وثلاثون للعنوان الواحد)، وبدونه يرى الخادم عنوان الوسيط لكل الزبائن. |

## متغيرات يقرؤها غير `config.ts`

| الاسم | مطلوب | المعنى |
| --- | --- | --- |
| `PGHOST` | نعم | Postgres address (the standard libpq variable). |
| `PGPORT` | لا (5432) | Postgres port. |
| `PGHOST_DIRECT` | خلف PgBouncer | Postgres address for what cannot go through a pooler (migrations, theme render sessions, listeners). Set it when PGHOST is PgBouncer in transaction mode; default PGHOST. |
| `PGPORT_DIRECT` | لا | Its port (default PGPORT). |
| `PGDATABASE` | نعم | The program database. |
| `PGSSLMODE` | لا | TLS to Postgres, when it is not on the same private network. |
| `ARABFY_APP_PASSWORD` | نعم | Password of the arabfy_app role (every use case). |
| `ARABFY_PLATFORM_PASSWORD` | نعم | Password of the arabfy_platform role (cross-store reads, read only). |
| `ARABFY_RENDER_PASSWORD` | نعم | Password of the arabfy_render role (theme render threads). |
| `ARABFY_MIGRATOR_PASSWORD` | عند الترحيل | Password of the arabfy_migrator role, for the one-off tools only: the program refuses to start while it holds it. |
| `ARABFY_ADMIN_USER` | عند التهيئة | The database superuser for pnpm admin:promote and the bootstrap. |
| `ARABFY_ADMIN_PASSWORD` | عند التهيئة | Its password, for the one-off tools only: the program refuses to start while it holds it. |
| `ARABFY_WORKSHOP_IMAGE` | لا | The workshop image the studio starts (default arabfy-workshop:dev). |
| `ARABFY_EXTRACT_IMAGE` | لا | The file-extraction image (default arabfy-extract:dev). |
