# مسارات صفحة الويب وجوابها في Arabfy

**ملف مولَّد.** استُخرج من كل ملفات `web/` في نوبل عند `main` 540d4b99 (ما عدا لوحة المدير والشروحات والترجمة)، بالبحث عن كل نص يبدأ بـ `/api/`. لا يُعدَّل باليد: السكربت الذي ولّده يُنقل إلى `tools/gates/` في م0، ويُفشل البناء إذا نادت الصفحة مسارًا ليس هنا.

- **يُنفَّذ:** Arabfy تجيبه بشكل الرد الذي تعرفه الصفحة.
- **فارغ:** ردّ صحيح الشكل بلا محتوى، فتخفي الصفحة الجزء الذي يعتمد عليه.
- **يُحسم عند النقل:** لم يُفهم بعد ما تنتظره الصفحة منه. يُقرأ كوده قبل بناء مرحلته.

`:id` مكان أي معرّف في المسار. الطريقة (GET أو POST) لا تظهر هنا، لأن الاستخراج من النص: تُضاف عند النقل من كود الخادم.

| العدد | الجواب |
| --- | --- |
| 40 | يُنفَّذ |
| 46 | فارغ |
| 6 | يُحسم عند النقل |
| **92** | **المجموع** |

| المسار | الجواب | ملاحظة | يناديه |
| --- | --- | --- | --- |
| `/api/:id/:id` | يُحسم عند النقل | لا قاعدة تطابقه | resource-center.js |
| `/api/account/email` | يُنفَّذ | تأكيد البريد بالشريط الحالي | index.html |
| `/api/account/email/start` | يُنفَّذ | تأكيد البريد بالشريط الحالي | index.html |
| `/api/account/email/verify` | يُنفَّذ | تأكيد البريد بالشريط الحالي | index.html |
| `/api/auth/codes` | يُنفَّذ | القسم 8 | index.html |
| `/api/auth/google/claim` | فارغ | الدخول بحساب Google مؤجّل | index.html |
| `/api/auth/google/start` | فارغ | الدخول بحساب Google مؤجّل | index.html |
| `/api/auth/login` | يُنفَّذ | القسم 8 | index.html |
| `/api/auth/logout` | يُنفَّذ | القسم 8 | index.html |
| `/api/auth/providers` | يُنفَّذ | قائمة فارغة، فيختفي زر Google | index.html |
| `/api/auth/recover` | يُنفَّذ | القسم 8 | index.html |
| `/api/auth/register` | يُنفَّذ | القسم 8 | index.html |
| `/api/databases` | فارغ | لا مشاريع بكود ولا تكاملات | infrastructure-center.js |
| `/api/domains` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | index.html، infrastructure-center.js، publish-flow.js |
| `/api/domains/:id` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | infrastructure-center.js |
| `/api/domains/contact` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | infrastructure-center.js، publish-flow.js |
| `/api/domains/orders/:id` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | infrastructure-center.js، publish-flow.js |
| `/api/domains/quote` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | infrastructure-center.js، publish-flow.js |
| `/api/domains/search` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | infrastructure-center.js، publish-flow.js |
| `/api/errors/client` | يُنفَّذ | تسجيل خطأ الصفحة برقم التتبّع، بحدّ حجم وحدّ لكل عنوان ودون بيانات شخصية | index.html |
| `/api/examples` | فارغ | الثيمات الجاهزة تُعرض من /api/sanono فقط | index.html |
| `/api/examples/:id` | فارغ | الثيمات الجاهزة تُعرض من /api/sanono فقط | index.html |
| `/api/github` | فارغ | لا مشاريع بكود ولا تكاملات | index.html |
| `/api/github/complete` | فارغ | لا مشاريع بكود ولا تكاملات | index.html |
| `/api/github/install` | فارغ | لا مشاريع بكود ولا تكاملات | index.html |
| `/api/github/link` | فارغ | لا مشاريع بكود ولا تكاملات | index.html |
| `/api/github/repos` | فارغ | لا مشاريع بكود ولا تكاملات | index.html |
| `/api/intake` | يُنفَّذ | المسارات ومستويات النموذج | index.html |
| `/api/integrations` | فارغ | لا مشاريع بكود ولا تكاملات | index.html |
| `/api/me` | يُنفَّذ | الحساب | index.html |
| `/api/model-tiers` | يُنفَّذ | المسارات ومستويات النموذج | tier-picker.js |
| `/api/notifications/whatsapp` | فارغ | إشعارات واتساب مؤجّلة | index.html |
| `/api/notifications/whatsapp/start` | فارغ | إشعارات واتساب مؤجّلة | index.html |
| `/api/notifications/whatsapp/verify` | فارغ | إشعارات واتساب مؤجّلة | index.html |
| `/api/plans` | يُنفَّذ | قوائم فارغة بالشكل الصحيح | index.html، publish-flow.js |
| `/api/points` | يُنفَّذ | رصيد الذكاء من دفتر الاستهلاك | index.html |
| `/api/points/checkout` | فارغ | لا شحن رصيد | index.html |
| `/api/points/statement` | يُنفَّذ | رصيد الذكاء من دفتر الاستهلاك | index.html |
| `/api/pricing` | يُنفَّذ | قوائم فارغة بالشكل الصحيح | index.html، pricing.js |
| `/api/projects` | يُنفَّذ | قائمة المتاجر وإنشاء متجر | index.html، publish-flow.js، targets-tab.js |
| `/api/projects/:id` | يُنفَّذ | متجر واحد | app-chip.js، app-preview.js، index.html، infrastructure-center.js، publication-operations.js، targets-tab.js، tier-picker.js |
| `/api/projects/:id/:id` | يُحسم عند النقل | مسار عام تبنيه الصفحة من اسم الفعل: يُحصى كل فعل في م6 | index.html |
| `/api/projects/:id/attachments` | يُنفَّذ | مهمة البناء وحالتها | index.html |
| `/api/projects/:id/backup` | فارغ | لا كود ولا قاعدة بيانات للتاجر | index.html |
| `/api/projects/:id/checkout` | فارغ | خطط الاستضافة والدومينات | index.html، publish-flow.js |
| `/api/projects/:id/connect` | فارغ | التكاملات مؤجّلة | index.html |
| `/api/projects/:id/data` | فارغ | لا كود ولا قاعدة بيانات للتاجر | index.html |
| `/api/projects/:id/dedicated` | فارغ | خطط الاستضافة والدومينات | publish-flow.js |
| `/api/projects/:id/delete` | يُنفَّذ | إدارة المتجر | index.html |
| `/api/projects/:id/disconnect` | فارغ | التكاملات مؤجّلة | index.html |
| `/api/projects/:id/domains` | فارغ | خطط الاستضافة والدومينات | index.html، publish-flow.js |
| `/api/projects/:id/downgrade` | فارغ | خطط الاستضافة والدومينات | index.html |
| `/api/projects/:id/events` | يُنفَّذ | مهمة البناء وحالتها | index.html |
| `/api/projects/:id/file` | فارغ | لا كود ولا قاعدة بيانات للتاجر | index.html |
| `/api/projects/:id/files` | فارغ | لا كود ولا قاعدة بيانات للتاجر | index.html |
| `/api/projects/:id/identify` | يُحسم عند النقل | يُقرأ كود الصفحة والخادم في م3 أو م6 | index.html |
| `/api/projects/:id/launch` | فارغ | خطط الاستضافة والدومينات | publish-flow.js |
| `/api/projects/:id/open` | يُنفَّذ | إدارة المتجر | index.html |
| `/api/projects/:id/pause` | يُحسم عند النقل | يُقرأ كود الصفحة والخادم في م3 أو م6 | index.html |
| `/api/projects/:id/prompt` | يُنفَّذ | مهمة البناء وحالتها | index.html |
| `/api/projects/:id/publish` | يُنفَّذ | نشر المسودة، وإيقاف ظهور المتجر | index.html، publish-flow.js |
| `/api/projects/:id/quote` | فارغ | خطط الاستضافة والدومينات | index.html |
| `/api/projects/:id/rename` | يُنفَّذ | إدارة المتجر | index.html |
| `/api/projects/:id/restore` | يُحسم عند النقل | يُقرأ كود الصفحة والخادم في م3 أو م6 | index.html |
| `/api/projects/:id/revert` | يُنفَّذ | نسخ الثيم والرجوع | index.html |
| `/api/projects/:id/rollback` | فارغ | خطط الاستضافة والدومينات | publish-flow.js |
| `/api/projects/:id/seat` | فارغ | خطط الاستضافة والدومينات | publish-flow.js |
| `/api/projects/:id/slug` | يُنفَّذ | إدارة المتجر | index.html، publish-flow.js |
| `/api/projects/:id/source` | فارغ | لا كود ولا قاعدة بيانات للتاجر | index.html |
| `/api/projects/:id/star` | يُنفَّذ | إدارة المتجر | index.html |
| `/api/projects/:id/state` | يُنفَّذ | مهمة البناء وحالتها | index.html، publish-flow.js |
| `/api/projects/:id/stop` | يُنفَّذ | مهمة البناء وحالتها | index.html |
| `/api/projects/:id/surface-check` | يُحسم عند النقل | يُقرأ كود الصفحة والخادم في م3 أو م6 | index.html |
| `/api/projects/:id/switch` | فارغ | التكاملات مؤجّلة | index.html |
| `/api/projects/:id/tier` | يُنفَّذ | إدارة المتجر | index.html |
| `/api/projects/:id/unpublish` | يُنفَّذ | نشر المسودة، وإيقاف ظهور المتجر | index.html |
| `/api/projects/:id/versions` | يُنفَّذ | نسخ الثيم والرجوع | index.html |
| `/api/projects/from-github` | فارغ | لا استيراد من GitHub | index.html |
| `/api/publication-reviews` | فارغ | لا مشاريع بكود ولا تكاملات | publication-reviews.js |
| `/api/purchase` | فارغ | لا مشاريع بكود ولا تكاملات | index.html |
| `/api/sanono` | يُنفَّذ | الثيمات الجاهزة والبدء من قالب | index.html |
| `/api/sanono/:id` | يُنفَّذ | بطاقة ثيم جاهز واحد | index.html |
| `/api/sanono/:id/start` | يُنفَّذ | البدء من قالب بلا نموذج: متجر ثم الثيم، وحساب الدخول هو حساب Arabfy (لا يُقرأ `owner`) | index.html |
| `/api/server-monitor/:id` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | resource-center.js |
| `/api/servers` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | index.html، infrastructure-center.js، publish-flow.js |
| `/api/servers/:id` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | infrastructure-center.js، publish-flow.js |
| `/api/servers/checkout` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | infrastructure-center.js |
| `/api/servers/quote` | فارغ | الاستضافة مركزية والدومين الخاص مؤجّل | infrastructure-center.js |
| `/api/service-requests` | يُنفَّذ | «اطلب موقعك» | index.html، order-site.js |
| `/api/service-requests/mine` | يُنفَّذ | «اطلب موقعك» | index.html |
| `/api/service-requests/upload` | يُنفَّذ | «اطلب موقعك» | order-site.js |
| `/api/stacks` | فارغ | لا مشاريع بكود ولا تكاملات | index.html |
