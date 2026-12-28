# التجربة المغلقة لعربفاي على خادم سويحا

> هذا الدليل يجهّز التجربة ولا ينفّذها. كل أمر فيه يُشغَّل على الخادم بيد المالك (أو بإذنه الصريح) وفي وقت هادئ. لم يُنفَّذ شيء منه على الخادم الحقيقي؛ جُرّب كله محليًا بلا Caddy (انظر «بروفة محلية» في آخره).
>
> **القاعدة الحاكمة:** سويحا إنتاج حقيقي على هذا الخادم. كل ما يخص عربفاي يحمل الاسم `arabfy-trial` (المشروع، والشبكة، والوحدات، والصور، والمجلدات). الخطوة الوحيدة التي تمسّ سويحا هي **الخطوة 6** (وسيط Caddy)، وفيها إعادة تشغيل قصيرة لحاوية Caddy. باقي الخطوات لا تلمس شيئًا من سويحا.

| الشيء | القيمة |
| --- | --- |
| المنصة | `https://arabfy.sawiha.net` → `127.0.0.1:8180` (واجهة المنصة) |
| المدير | `https://admin.arabfy.sawiha.net` → المنفذ نفسه |
| المتاجر | `https://<متجر>.shop.sawiha.net` و`checkout.shop.sawiha.net` و`media.shop.sawiha.net` → `127.0.0.1:8181` |
| التسجيل | مغلق: قائمة بريد مسموح لها يضعها المدير (`signup_mode`) |
| الورش | E2B (`WORKSHOP_PROVIDER=e2b`)، ولا `docker.sock` في أي حاوية |
| الفهرسة | مطفأة: `INDEXING=off` |

بعد الأوامر أدناه نرمز إلى أمر Compose بـ:

```sh
C="docker compose -f /opt/arabfy-trial/ops/trial/docker-compose.trial.yml --env-file /etc/arabfy-trial/compose.env"
```

اسم المشروع `arabfy-trial` مكتوب في الملف نفسه، فلا يلزم `-p`، ولا يستطيع أمر `$C` أن يمسّ مشروع سويحا.

## 1. فحص القرص والمنافذ والشبكات (توقّف إن فشل أي منها)

```sh
df -h / /var/lib/docker /opt        # الاستعمال أقل من 85% في كل سطر. إن زاد: توقّف.
docker system df                    # كم تأخذ الصور والوحدات الآن
free -h                             # يلزم نحو 5 غ.ب حرة (البرنامج 3 + القاعدة 2 كحدّ أقصى)
nproc                               # 3 معالجات كحدّ أقصى للتجربة (2 + 1)
ss -ltn | grep -E ':(8180|8181)\b' || echo "المنفذان حرّان"
docker network ls -q | xargs docker network inspect --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}' | grep -E '10\.231\.' || echo "النطاق 10.231.30.0/24 حرّ"
```

- القرص أكثر من 85%: لا تتابع. أفرغ ما هو **ملكك** فقط (صور وملفات مؤقتة أنشأتها أنت). لا `docker system prune` ولا `docker volume prune`: يلمسان ما لسويحا.
- النطاق `10.231.30.0/24` أو `10.231.31.0/24` مأخوذ: اختر نطاقًا حرًّا وغيّره في `docker-compose.trial.yml` وفي `arabfy.caddy` (العنوانان `10.231.30.10` و`10.231.30.2`) وفي `TRUST_PROXY`.
- ما شُغل من منافذ في الخادم: 22 و80 و443 و4200 و127.0.0.1:8443 و127.0.0.1:8444. منفذا التجربة 8180 و8181 غيرها.

## 2. تجهيز الخادم: الملفات والأسرار والشبكة والصور

**المجلدات (بصلاحيات مغلقة):**

```sh
install -d -m 700 /etc/arabfy-trial
install -d -m 755 /opt/arabfy-trial
```

**المصدر.** يلزم من المستودع `ops/` و`db/` فقط (يركّبها Compose للقراءة) والملف `Dockerfile` إن بنيت على الخادم. من جهازك، من جذر المستودع عند الإصدار المطلوب:

```sh
git archive --format=tar HEAD ops db Dockerfile package.json pnpm-lock.yaml tsconfig.json apps src themes docs/design/events docker | ssh root@<الخادم> 'tar -x -C /opt/arabfy-trial'
```

> لا تستعمل `/opt/nobel-code`: نشر سويحا يزامنه بـ`rsync --delete` فيمحو أي شيء ليس منه.

**الأسرار.** انسخ `ops/trial/env.example` إلى مكان مؤقت واملأ القيم (كل ما عُلّم SECRET يُولَّد بـ`openssl rand -base64 36 | tr -d '/+=\n'`)، ثم قسّمه إلى الملفين وأتلف النسخة المؤقتة:

```sh
cd /etc/arabfy-trial
awk '/^#### FILE: /{f=$3; next} f=="compose.env"{print > "compose.env"} f=="app.env"{print > "app.env"}' /root/trial.env
chmod 600 compose.env app.env && shred -u /root/trial.env
```

- كلمات الأدوار الأربع (`ARABFY_*_PASSWORD`) تُكتب في الملفين وتتطابق فيهما (24 حرفًا فأكثر).
- `MAIL_URL` هو عنوان واجهة البريد نفسه الذي في `NOBEL_MAIL_URL` عند سويحا (قراءة فقط منه)، و`MAIL_KEY` مفتاح **خاص بعربفاي** يعطيه لك مزوّد البريد، و`MAIL_FROM` صندوق واحد على نطاق مسموح للمزوّد. بدون الثلاثة لا يبدأ البرنامج.
- مفاتيح الاستوديو والورش (`OPENROUTER_*` و`FAL_API_KEY` و`E2B_API_KEY`) تُفكّ علامة التعليق عنها كلها معًا أو لا شيء.

**الشبكة.** تُنشأ مرة واحدة، قبل أي شيء، وخارج Compose، كي تستطيع حاوية Caddy الانضمام إليها (الخطوة 6) دون أن تتوقف على تشغيل التجربة:

```sh
docker network create --subnet 10.231.30.0/24 --ip-range 10.231.30.128/25 arabfy-trial-core
```

`--ip-range` يحصر ما يوزّعه Docker تلقائيًا في النصف الأعلى، فيبقى `10.231.30.2` (Caddy) و`10.231.30.10` (البرنامج) محجوزين لهما.

**الصور.** إما أن تبنيها على جهازك وتشحنها (الأخف على الخادم):

```sh
V=$(git rev-parse --short HEAD)
docker build -t arabfy-trial-app:$V .
docker save arabfy-trial-app:$V | gzip | ssh root@<الخادم> 'gunzip | docker load'
```

وإما على الخادم (يأكل معالجًا وقرصًا نحو 3 غ.ب مؤقتًا، فبعد فحص القرص وفي وقت هادئ وبـ`nice`):

```sh
cd /opt/arabfy-trial && ARABFY_VERSION=$V nice -n 19 $C build app
```

ضع `ARABFY_VERSION=$V` في `compose.env`. تحتفظ بالوسم السابق لتعود إليه (الخطوة 8).

## 3. قاعدة البيانات والترحيلات

```sh
$C up -d db
until [ "$($C ps db --format '{{.Health}}')" = healthy ]; do sleep 2; done
$C exec -T db psql -U postgres -d arabfy -f /db/bootstrap.sql          # ينشئ الأدوار الأربعة بلا كلمات
$C exec -T db sh /ops/postgres/set-role-passwords.sh                    # يضع كلماتها من compose.env
$C --profile tools run --rm tools node src/kernel/db/migrate-cli.ts    # يجب أن يقول: migrations: 37 applied
$C up -d app
until [ "$($C ps app --format '{{.Health}}')" = healthy ]; do sleep 3; done
```

**النسخة الأساسية اليومية (إلزامية):** هي وحدها التي تحذف من أرشيف WAL ما لم تعد النسخ المحفوظة تحتاجه. بدونها يكبر الأرشيف حتى يمتلئ القرص المشترك مع سويحا، وهذا ما حدث في 2026-12-28.

```sh
install -m 644 /opt/arabfy-trial/ops/trial/arabfy-trial-backup.cron /etc/cron.d/arabfy-trial-backup
docker exec -u postgres arabfy-trial-db-1 sh /ops/postgres/base-backup.sh   # أول نسخة الآن، لا غدًا
docker exec -u postgres arabfy-trial-db-1 sh /ops/postgres/backup-status.sh # يجب أن يخرج بصفر
```

إن توقّف `app` عن البدء فاقرأ `$C logs app --tail 30`: أسباب الرفض تسمّي المتغير (مثل `MAIL_URL is required when MAIL_TRANSPORT=http`) ولا تكرّر قيمته.

## 4. أول مدير

1. أضف بريد المدير إلى القائمة المسموحة (التسجيل مغلق)، وسجّل حسابًا عاديًا من `https://arabfy.sawiha.net` (الخطوة 6 لازمة قبل هذا، أو سجّل عبر `curl` على `127.0.0.1:8180` بترويسة `Host: arabfy.sawiha.net`).
2. على الخادم:

```sh
$C --profile tools run --rm tools node src/modules/admin/infra/promote-cli.ts <بريد المدير>
```

يقول `no account with that email` إن لم يوجد الحساب. ثم ادخل `https://admin.arabfy.sawiha.net`، وفعّل رمز الخطوتين، واحفظ رموز الاسترجاع خارج الخادم. التفاصيل: `docs/ops/runbook.md` القسم 3.

## 5. سجلات DNS (في Cloudflare، منطقة `sawiha.net`)

| النوع | الاسم | القيمة | الوسيط |
| --- | --- | --- | --- |
| A | `arabfy` | عنوان الخادم | DNS فقط (سحابة رمادية) |
| A | `admin.arabfy` | عنوان الخادم | DNS فقط |
| A | `*.shop` | عنوان الخادم | DNS فقط |

- **السحابة رمادية:** الحرف العام من مستويين (`*.shop.sawiha.net`) لا تغطيه شهادة Cloudflare المجانية، وعنوان الزبون يصل إلى البرنامج من `X-Forwarded-For` بلا طبقة ثالثة.
- تأكد قبل الإضافة أنه لا سجل قديم بهذه الأسماء: `dig +short arabfy.sawiha.net`.
- رمز Cloudflare الذي تحمله حاوية Caddy (`CLOUDFLARE_API_TOKEN`) يجب أن يملك `Zone → DNS → Edit` على `sawiha.net`. هو نفسه الذي يصدر به سويحا شهاداته، فلا رمز جديد.
- أضف السجلات **قبل** الخطوة 6: Let's Encrypt يرفض بعد خمس إخفاقات في الساعة للاسم الواحد.

## 6. وسيط Caddy (الخطوة الوحيدة التي تمسّ سويحا)

حاوية Caddy (`nobel-caddy-1`) هي وحدها على 80 و443، وواجهة إدارتها مطفأة (`admin off`)، فلا `caddy reload`: يلزم **إعادة تشغيل الحاوية، وفيها انقطاع بضع ثوانٍ لكل مواقع سويحا**. اختر ساعة هادئة.

**التغيير بالضبط (ثلاثة أسطر من الفعل، لا ملف من سويحا يُعدَّل غير Caddyfile):**

1. ضمّ حاوية Caddy إلى شبكة التجربة بعنوان ثابت (لا يلزم تعديل ملف ولا إعادة بناء، ويبقى بعد `docker restart`):
   `docker network connect --ip 10.231.30.2 arabfy-trial-core nobel-caddy-1`
2. ألحق محتوى `ops/trial/arabfy.caddy` **في آخر** `Caddyfile` (ثلاث كتل: `(arabfy_tls)` ثم موقعا المنصة ثم موقع المتاجر).
3. `docker restart nobel-caddy-1`

**لماذا الانضمام إلى شبكة لا `host.docker.internal`:** منافذ التجربة مربوطة على `127.0.0.1` من الخادم، وحاوية Caddy لا تبلغ حلقة الخادم عبر `host-gateway` (عنوانه عنوان جسر Docker لا الحلقة)، ولبلوغها يلزم فتح المنفذ على عنوان الجسر، أي خروج عن شرط «حلقة الخادم فقط». الانضمام لا يعدّل ملف Compose لسويحا ولا يفتح منفذًا. البرنامج لا يفتح إلا عنوانه `10.231.30.10` على شبكة لا يملكها غير Caddy والتجربة.

**الخطوات المأمونة:**

```sh
# أ. أين الملف الذي تقرؤه الحاوية؟ (تركيب ملف مفرد: يتبع الملف نفسه لا اسمه)
docker inspect nobel-caddy-1 --format '{{range .Mounts}}{{.Source}} -> {{.Destination}}{{"\n"}}{{end}}' | grep /etc/caddy/Caddyfile
CADDYFILE=<المسار من الأمر السابق>

# ب. حالة سويحا قبل التغيير (احفظها للمقارنة)
curl -sI https://<NOBEL_APP_DOMAIN> | head -1
docker logs --tail 5 nobel-caddy-1

# ج. نسخة للرجوع الفوري، خارج مجلد سويحا (نشرها يمحو ما حوله)
install -d -m 700 /root/arabfy-trial-backup
cp -p "$CADDYFILE" /root/arabfy-trial-backup/Caddyfile.before

# د. الملف الجديد كاملًا في مكان مؤقت
cat "$CADDYFILE" /opt/arabfy-trial/ops/trial/arabfy.caddy > /root/arabfy-trial-backup/Caddyfile.new

# هـ. تحقّق منه كاملًا في حاوية مؤقتة بلا شبكة وبالصورة نفسها (فيها وحدة Cloudflare)
docker exec nobel-caddy-1 env | grep -E '^(ACME_EMAIL|CLOUDFLARE_API_TOKEN|NOBEL_|TRUE_COLOR_CF_TOKEN)' > /root/arabfy-trial-backup/caddy.env && chmod 600 /root/arabfy-trial-backup/caddy.env
docker run --rm --network none --env-file /root/arabfy-trial-backup/caddy.env \
  -v /root/arabfy-trial-backup/Caddyfile.new:/etc/caddy/Caddyfile:ro nobel-caddy:current \
  caddy validate --config /etc/caddy/Caddyfile
shred -u /root/arabfy-trial-backup/caddy.env
```

يجب أن يقول `Valid configuration`. **لا تتابع بغير ذلك.** (في المستودع، `caddy validate` على صورة `caddy:2` العادية بعد حذف أسطر `dns cloudflare` فقط، لأن الصورة العادية بلا وحدة Cloudflare؛ فهذا فحص صياغة وتعارض كتل، لا فحص الوحدة. فحص الخادم بصورة `nobel-caddy:current` هو الكامل.)

```sh
# و. التطبيق: اكتب داخل الملف نفسه (cat >) لا بنقل ملف مكانه (mv)، وإلا بقيت الحاوية على النسخة القديمة
cat /root/arabfy-trial-backup/Caddyfile.new > "$CADDYFILE"
docker network connect --ip 10.231.30.2 arabfy-trial-core nobel-caddy-1
docker restart nobel-caddy-1

# ز. بعد عشر ثوانٍ: سويحا سليمة؟ والتجربة تُصدر شهاداتها (دقيقة إلى ثلاث)
sleep 10; curl -sI https://<NOBEL_APP_DOMAIN> | head -1
docker logs --since 3m nobel-caddy-1 2>&1 | grep -iE 'error|obtain|certificate' | tail -20
```

- إن لم تُجب سويحا بعد `restart`: **ارجع فورًا** (الخطوة 8-ج) ثم افحص.
- **تنبيه دوام:** نشر سويحا القادم يستبدل `Caddyfile` من مستودعها ويعيد إنشاء حاوية Caddy، فتزول كتل عربفاي والانضمام. للتثبيت يضيف مالك سويحا في مستودعها (التزام عادي): كتل `arabfy.caddy` في `Caddyfile`، وفي `compose.yaml` تحت خدمة `caddy`:
  ```yaml
      networks:
        default:
          ipv4_address: 172.28.0.10
        arabfy-trial-core:
          ipv4_address: 10.231.30.2
  ```
  وفي آخره `networks:` الأعلى: `arabfy-trial-core: { external: true }`. **لا يُضاف هذا قبل وجود الشبكة** (الخطوة 2)، وإلا فشل `compose up` لسويحا؛ ويُزال عند إنهاء التجربة (الخطوة 9).

## 7. فحوص الصحة

على الخادم، قبل Caddy وبعده:

```sh
curl -fsS -H 'Host: arabfy.sawiha.net' http://127.0.0.1:8180/healthz         # alive
curl -fsS -H 'Host: arabfy.sawiha.net' http://127.0.0.1:8180/readyz          # {"status":"ready","checks":{"database":"ok","outbox":"ok"}}
curl -sI  -H 'Host: x.shop.sawiha.net' http://127.0.0.1:8181/robots.txt      # x-robots-tag: noindex, nofollow
```

من أي جهاز، بعد الخطوة 6:

```sh
curl -fsS https://arabfy.sawiha.net/readyz
curl -sI  https://admin.arabfy.sawiha.net/ | grep -i -E 'HTTP/|x-robots-tag'
curl -s   https://أي-اسم.shop.sawiha.net/robots.txt                           # User-agent: * / Disallow: /
curl -sI  https://checkout.shop.sawiha.net/ | head -1
```

وعلى الخادم: `docker stats --no-stream` (الحدود: البرنامج 2 معالج و3 غ.ب، القاعدة 1 و2 غ.ب)، و`df -h /var/lib/docker`، وأن سويحا ما زالت تُجيب. والنسخ الاحتياطي: `$C exec -T -u postgres db sh /ops/postgres/base-backup.sh` مرة قبل الإعلان، ثم يوميًا (cron) مع نسخها خارج الخادم؛ الأرشيف على القرص نفسه فيراقَب حجمه.

## 8. الرجوع

**أ. نسخة برنامج سيئة** (القاعدة سليمة): `ARABFY_VERSION=<الوسم السابق>` في `compose.env` ثم `$C up -d app`.

**ب. القاعدة:** الاسترجاع إلى لحظة كما في `docs/ops/runbook.md` القسم 4، بأسماء وحدات التجربة (`arabfy-trial_pgdata` و`arabfy-trial_backup`) بدل `arabfy_*`، وبـ`$C` بدل أمر الإنتاج.

**ج. Caddy (الأسرع، يعيد سويحا كما كانت):**

```sh
cat /root/arabfy-trial-backup/Caddyfile.before > "$CADDYFILE"
docker restart nobel-caddy-1
curl -sI https://<NOBEL_APP_DOMAIN> | head -1
```

(الانضمام إلى الشبكة يمكن تركه؛ لا يضرّ. افصله بـ`docker network disconnect arabfy-trial-core nobel-caddy-1` عند الإنهاء.)

**د. إيقاف التجربة مع إبقاء بياناتها:** `$C stop`.

## 9. التنظيف (يزيل ما يخص `arabfy-trial` فقط)

بالترتيب، وبعد رجوع Caddy (8-ج):

```sh
docker network disconnect arabfy-trial-core nobel-caddy-1      # وأزل أسطر الشبكة من compose.yaml عند سويحا إن أُضيفت
$C --profile tools down -v                                      # حاويات المشروع ووحداته: arabfy-trial_pgdata / _backup / _media فقط
docker network rm arabfy-trial-core
docker images --format '{{.Repository}}:{{.Tag}}' | grep '^arabfy-trial-app:' | xargs -r docker rmi
rm -rf /opt/arabfy-trial /etc/arabfy-trial /root/arabfy-trial-backup
```

ثم احذف سجلات DNS الثلاثة. **لا** `docker system prune` ولا `docker volume prune` ولا `docker image prune`: كلها تمسّ ما ليس لك. تأكد: `docker ps -a --filter name=arabfy-trial` و`docker volume ls -f name=arabfy-trial` فارغان.

## بروفة محلية (بلا Caddy)

جُرّبت التجربة كلها محليًا باسم مشروع آخر (`arabfy-rehearsal`) وشبكة أخرى (`TRIAL_CORE_NETWORK=arabfy-rehearsal-core`) ومنفذين آخرين (`TRIAL_PLATFORM_PORT` و`TRIAL_STOREFRONT_PORT`): بُني الصورة، وأُنشئت الأدوار، وطُبّقت الترحيلات 37، وأجاب `/readyz` و`robots.txt` بالترويسة، ووصلت إليه حاوية بديلة بعنوان `10.231.30.2` على الشبكة نفسها (بديل Caddy)، ثم أُزيل كل شيء بوحداته. للإعادة:

```sh
docker network create --subnet 10.231.30.0/24 --ip-range 10.231.30.128/25 arabfy-rehearsal-core
R="docker compose -p arabfy-rehearsal -f ops/trial/docker-compose.trial.yml --env-file <ملف التجربة المحلي>"
$R build app && $R up -d db   # ثم خطوة 3 كما هي بـ$R
$R --profile tools down -v && docker network rm arabfy-rehearsal-core && docker rmi arabfy-trial-app:rehearsal
```
