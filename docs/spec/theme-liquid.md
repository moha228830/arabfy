# مرجع Liquid للثيم (العقد 1)

هذا ما يكتبه الثيم بالضبط، ويطبّقه العارض بالضبط. المصدر البرمجي للقوائم هو `src/modules/themes/domain/contract.ts`، وأشكال البيانات في `storefront-data.ts`. الأسماء والسلوك على طريقة ثيمات Shopify (Online Store 2.0) حيث لا يُذكر غير ذلك، لأن نموذج الذكاء يعرفها جيدًا.

## القوالب والأقسام

- `templates/<اسم>.json`:

```json
{
  "sections": {
    "hero": { "type": "hero", "settings": { "heading": "..." }, "blocks": { "b1": { "type": "slide", "settings": {} } }, "block_order": ["b1"] }
  },
  "order": ["hero"]
}
```

- اسم القالب يحدد الملف: `product` ← `templates/product.json`، وصفحة بقالب `page.about` ← `templates/page.about.json`.
- العارض يعرض أقسام `order` بترتيبها، كلٌّ في `<div id="section-<id>" class="section section-<type>">`، ويضع الناتج في `content_for_layout`، ثم يعرض `layout/theme.liquid`.
- **داخل القسم:** `section.id` و`section.settings.<x>` و`section.blocks` (مرتّبة حسب `block_order`، ولكل block: `block.id` و`block.type` و`block.settings`).
- **قيم الإعدادات:** تؤخذ من JSON القالب. والإعداد غير المذكور يأخذ `default` من مخطط القسم.
- `{% schema %} … {% endschema %}` في آخر القسم: JSON فيه `name` و`settings` (لكل إعداد `type` و`id` و`label` و`default` اختياري) و`blocks` اختياري. لا يُعرض شيء منه.
  - أنواع الإعدادات: `text` و`textarea` و`richtext` و`number` و`range` و`checkbox` و`select` و`color` و`image_picker` و`url` و`product` و`collection` و`content_type`.
  - قيمة الأنواع `text` و`textarea` و`richtext` (في `default` وفي قوالب JSON و`settings_data.json`) نص واحد للغتين، أو `{ "ar": "...", "en": "..." }`؛ يقرأ القالب `section.settings.x` فيجد قيمة لغة الصفحة، وفارغًا إن لم تُكتب لها قيمة (فيعمل `| default:`). انظر المواصفة 11.4.1.
- `{% section 'name' %}`: يعرض قسمًا ثابتًا في `layout` (مثل الرأس والتذييل)، وإعداداته من `config/settings_data.json` تحت `sections.<name>`.
- `{% render 'snippet', var: value %}`: من `snippets/` فقط، بنطاق معزول. عمق التضمين حتى 10.
- `{% style %} … {% endstyle %}`: يخرج `<style>` (الأنماط المضمَّنة مسموحة).

## الكائنات (أسماء Liquid)

| الكائن | الحقول |
| --- | --- |
| `shop` | `name` و`currency` و`locale` و`locales` و`email` و`phone` و`whatsapp` و`taxes_included` (م24: صحيح فقط لمتجر مسجَّل في الضريبة أسعاره شاملة لها) |
| `product` | `id` و`handle` و`title` و`description` و`url` و`images` و`featured_image` و`options` و`variants` و`selected_or_first_available_variant` و`available` و`price` و`price_min` و`price_max` و`compare_at_price` و`suggested` و`fields.<x>` |
| المتغير | `id` و`title` و`options` و`price` و`compare_at_price` و`sku` و`available` |
| `collection` | `id` و`handle` و`title` و`description` و`url` و`image` و`products` و`products_count` و`suggested` و`fields.<x>` |
| `collections` | `collections['handle']` أو `collections.handle` لتصنيف واحد، و`{% for c in collections %}` للكل (مرقَّمة) |
| `content` | `content.<type>` قائمة إدخالات مرقَّمة، ولكل إدخال `id` وحقوله باسمها |
| `page` | `handle` و`title` و`content` و`paragraphs` (قائمة الفقرات: كتل يفصل بينها سطر فارغ) و`url` و`suggested` |
| `cart` | `item_count` و`items` و`total_price` و`currency` و`taxes_included` (م24، مثل `shop.taxes_included`؛ ولا `total_tax` لأن التوصيل غير معروف في صفحة السلة) (في م1 من بيانات المثال، وفي م5 من السلة الحقيقية)، و`loyalty_points` (م27: النقاط التي يكسبها هذا الطلب، وصفر حين لا برنامج ولاء)، وفي كل سطر: `title` و`variant_title` و`url` و`image` و`price` و`line_price` و`quantity` و`variant_id` و`product_handle`؛ و`notices` سطور أُزيلت وحدها (`code` و`title`). الأسعار بأصغر وحدة، وصفحة فيها سلة بها سطور لا تدخل ذاكرة الصفحات المشتركة |
| `search` | `terms` و`results` و`results_count` (مرقَّمة) |
| `settings` | قيم `config/settings_data.json` تحت `current` |
| `request` | `locale` و`path` و`host` و`page_type` |
| `routes` | `root_url` و`cart_url` و`search_url` و`collections_url` و`all_products_collection_url` |
| `template` | `name` (مثل `product`) |

- **المال:** قيمة المال في Liquid رقم صحيح بأصغر وحدة للعملة (مثل `price` = 12500). العرض بفلتر `money` (يعطي `125.00 ر.ق` أو `QAR 125.00` حسب اللغة) أو بفلتر `money_without_currency`. لا حساب للمال في الثيم.
- **`suggested` (مقترح، م15):** في عنوان المعاينة فقط، يعرض المحرّك مسودات الذكاء التي لم يعتمدها التاجر (منتجات وتصنيفات وصفحات) مع البيانات المنشورة، و`suggested` فيها `true`. وفي عنوان المتجر `suggested` دائمًا `false` ولا توجد هذه المسودات أصلًا. **الثيم الذي يقرأ `.suggested` في أي قالب** يرسم شارته بنفسه (مثل `{% if product.suggested %}<span class="badge">{{ 'common.suggested' | t }}</span>{% endif %}`) ويبقى العنوان كما هو. **والثيم الذي لا يقرؤه** يضيف المحرّك أمام العنوان «مقترح · » أو "Suggested · " فتظهر العلامة في أي ثيم. مسودات التاجر نفسه لا تظهر في المعاينة.
- **الصورة:** `src` و`alt` و`width` و`height`. تُعرض بـ `{{ image | image_url: width: 600 | img_tag: image.alt }}`.

## الترقيم

```liquid
{% paginate collection.products by 12 %}
  {% for product in collection.products %} … {% endfor %}
  {{ paginate | default_pagination }}
{% endpaginate %}
```

- الحدّ الأقصى 48 في الصفحة. القائمة غير المرقَّمة تعطي أول 48 فقط.
- `paginate` فيه `current_page` و`pages` و`items` و`previous` و`next`.

## النماذج

`{% form 'cart_add', product %} … {% endform %}` يخرج `<form method="post" action="/cart/add">`، ومعه حقل خفي باسم `form_type` ورمز حماية. الأنواع: `cart_add` و`cart_update` و`cart_contact` (جوال المتسوّق على سلته، حقله `phone`) و`checkout` و`contact` و`newsletter`. وحقل المتغير في `cart_add` اسمه `id`. ونموذج `cart_add` الذي أُعطي منتجًا يحمل `data-product-handle` باسم ذلك المنتج: به تميّز البوابة نموذج صفحة المنتج نفسها من نماذج بطاقات المنتجات المجاورة، فلا يُحتسب نموذج منتج آخر شراءً لهذه الصفحة.

## الفلاتر الخاصة بالمحرّك

| الفلتر | المثال |
| --- | --- |
| `t` | `{{ 'cart.title' \| t }}` من `locales/<اللغة>.json`، ومفتاح مفقود يعرض المفتاح نفسه، والبوابة ترفضه (ب10) |
| `asset_url` | `{{ 'theme.css' \| asset_url }}` ← `/assets/<رقم النسخة>/theme.css` |
| `stylesheet_tag` و`script_tag` | `{{ 'theme.js' \| asset_url \| script_tag }}` ← `<script src="…" defer></script>` |
| `image_url` | `{{ image \| image_url: width: 600 }}` |
| `img_tag` | `<img src alt width height loading="lazy">` |
| `link_to` | `{{ product.title \| link_to: product.url }}` |
| `within` | `{{ product.url \| within: collection }}` |
| `money` و`money_without_currency` | مذكوران أعلاه |
| `default_pagination` | روابط الصفحات |

## ما يرفضه العارض والبوابة

- وسم أو فلتر خارج القائمة.
- `include` (يُستعمل `render`).
- `<script>` مضمَّن أو `on*=` في القوالب.
- روابط خارجية لسكربت أو خط أو صورة.
- SVG ملفًّا.

## قرارات أُضيفت بعد كتابة الثيم الأساسي

أسئلة ظهرت أثناء كتابة الثيم الأساسي، وهذه إجاباتها. العارض والثيم يلتزمان بها.

1. **عناصر السلة:**
   - حقول كل عنصر: `key` و`variant_id` و`title` و`variant_title` و`url` و`image` و`price` و`quantity` و`line_price`.
   - في م1 يقدّم العارض سلة فارغة (`item_count` = 0)، والسلة الحقيقية تأتي في م5.
2. **نموذج `cart_update`:** حقل رقمي باسم `updates[]` لكل سطر، بترتيب `cart.items`.
3. **`config/settings_data.json`:** على شكل Shopify، `{ "current": { …القيم…, "sections": { "<اسم>": { "settings": {} } } } }`. أي أن `sections` داخل `current`، لا بجانبه.
4. **قيمة `image_picker`:** إما فارغة، أو كائن `{ "src", "alt", "width", "height" }`، و`src` مسار على المنصة نفسها. العارض يرفض أي `src` خارجي. صورة من ملفات الثيم نفسه تُكتب بلا رقم نسخة: `"src": "/assets/hero.jpg"`، والعارض يجعلها `/assets/<رقم النسخة>/hero.jpg` للنسخة المعروضة. هكذا تدخل صورة مولَّدة إعدادَها ويبقى الإعداد للتاجر يغيّره من المحرّر. والبوابة ترفض اسمًا لا ملف له في `assets/` (`b4.image_missing`).
5. **النصوص:**
   - `product.description` و`page.content` نص عادي في النسخة الأولى (لا HTML)، ويُهرَّب تلقائيًا.
   - الفقرات بأسطر فارغة. `page.paragraphs` قائمة جاهزة بها (كل كتلة فقرة، والسطر المفرد داخلها `newline_to_br`)، أما `product.description` فيعرضها الثيم بـ `white-space: pre-line`.
6. **روابط الصفحات:** `page.url` = `/pages/<handle>`، مثل Shopify. بهذا لا تتعارض مع المسارات المحجوزة.
7. **معاملات الاستعلام:**
   - البحث `q`، والترقيم `page`. لا يمرّ معامل غيرهما إلى القالب في م1.
   - رابط النموذج: `routes.search_url`.
8. **مبدّل اللغة:** لا يدخل م1، ويُضاف مع مسارات اللغة.
9. **خيارات المتغير:** `variant.options` قائمة قيم بترتيب `product.options`.
10. **المتغيرات غير المعرّفة:** تُعرض فارغة بلا خطأ (العارض ليس `strictVariables`)، كما في Shopify.
11. **`paginate`:**
    - الهدف أي تعبير، ومنه البحث بالأقواس مثل `content[section.settings.content_type]`.
    - `by` رقم ثابت أو متغير، ويُقصّ إلى 1–48.
12. **حماية النماذج:**
    - لا رمز حماية داخل النموذج، لأن الصفحات تُحفظ في الكاش ويراها الجميع، فلا يمكن أن تحمل رمزًا خاصًا بكل زائر.
    - الحماية في المحرّك عند استقبال الطلب: يفحص ترويسة `Origin`، وكوكي السلة `SameSite=Lax`. يُبنى هذا في م5 مع السلة.
13. **عنوان إتمام الطلب:** النموذج يرسل إلى `/checkout` على عنوان المتجر، والمحرّك يحوّله إلى عنوان إتمام الطلب (القسم 4.2). يُبنى في م5.
14. **`{% sections 'a', 'b' %}`:** يعرض عدة أقسام ثابتة متتالية، بالطريقة نفسها التي يعرض بها `{% section %}`.
15. **`image_url`:** يضيف `?width=` و`&height=` إلى الرابط، وخادم الصور يصغّر الصورة بها (م4).
16. **`{% render %}`:** يقبل اسمًا ثابتًا بين علامتي تنصيص فقط، لا متغيرًا.
    - **القسمة:** `divided_by` تُبقي الكسر (`7 | divided_by: 2` ← `3.5`)، بخلاف Shopify. رقم يقرؤه الزائر (نسبة خصم، أيام) يُختم بـ`| floor` أو `| round`.
17. **كتلة التطبيق `@app`:**
    - هو اسم نوع كتلة محجوز للتطبيقات (المصدر: `APP_BLOCK_TYPE` في `contract.ts`). يجوز أن يذكره مخطط القسم بلا إعدادات: `"blocks": [{ "type": "@app" }]`، ويجوز أن يضع التاجر في القالب كتلة منه.
    - في هذه النسخة لا يعرض المحرّك شيئًا لهذه الكتلة. لا تظهر في `section.blocks`، فلا يعدّها `size` ولا تمرّ بحلقة `for`، ولا يحتاج الثيم إلى معالجة خاصة لها.
    - النوع `@app` بلا إعدادات من الثيم، لأن التطبيق هو الذي يأتي بها لاحقًا. كل نوع آخر يبدأ بـ `@` مرفوض في البوابة (ب4)، وكذلك `@app` إن حمل إعدادات.
    - تمرّ بها البوابة بلا خطأ، فمخطط قسم فيه `@app` وقالب يضع كتلة منه يجتازان ب3 وب4 وب6.
18. **شريط المعاينة (م15، EDT-11):** يضعه المحرّك لا الثيم، بعد وسم `<body>` مباشرة في كل صفحة معاينة، وعلى عنوان المعاينة فقط. فلا يرسمه الثيم ولا يتركه، ولا تصل إليه أنماطه (shadow DOM) ولا يحتاج سكربتًا. زرّاه رابطان إلى لوحة المتجر على المنصة: `<المنصة>/panel/#/stores/<المتجر>/customize?confirm=publish` و`...?confirm=discard`، وهناك جلسة التاجر وفحوص الطلب وعرض ما تغيّر قبل التأكيد، لأن عنوان المعاينة موقع آخر لا يحمل جلسته. وكذلك: السلة تعمل على المعاينة، وزر إتمام الطلب يرفضه الخادم بصفحة «هذه معاينة» ولا ينشئ طلبًا ولا يحجز مخزونًا ولا يستهلك كوبونًا.

## إضافات العقد 1 (الإصدار الصغير 1، م22)

العقد يبقى رقمه 1. ما يلي **إضافات** لا تكسر ثيمًا كُتب قبلها، لأن الثيم القديم لا يقرأ شيئًا منها (`CONTRACT_MINOR = 1` في `contract.ts`). المصدر هو المواصفة 18.5.

| الكائن | الحقول الجديدة |
| --- | --- |
| `product` | `brand` و`tags` (قائمة) و`attributes` (قائمة بنود `key` و`name` و`type` و`value` و`raw`) و`attribute.<key>` لبند واحد، و`addon_groups` (لكل مجموعة `id` و`name` و`min` و`max` و`required` و`input_type` و`options`، وفي الخيار `id` و`name` و`price`) و`has_addons`، و`preorder` و`preorder_expected_on`، و`sold_by_weight` و`unit` و`quantity_step` و`min_quantity` و`max_quantity` |
| المتغير | `image` (صورته الخاصة إن كانت له) و`barcode` و`weight` (بالغرام) |
| `collection` | `parent` و`children` (روابط: `title` و`url` و`handle`) و`filters` (لكل مرشّح `key` و`name` و`type` و`param` و`value` و`options`) |
| سطر `cart.items` | `key` و`note` و`addons` (`group` و`name` و`price`) و`has_addons` و`unit` و`min_quantity` و`max_quantity` و`quantity_step` و`preorder` و`preorder_expected_on`؛ ومن `notices` الرمز `addons_changed` |

- **التكلفة لا تصل الثيم أبدًا** (CAT-17): لا حقل ولا عمود في أي عرض يقرؤه العارض.
- **نموذج `cart_add`:** يقبل بعد `id` و`quantity` الحقل `addons[]` (معرّفات خيارات الإضافات، ويُهمَل الفارغ منها) والحقل `note` (ملاحظة السطر، حتى 200 حرف). الخادم يتحقق من الخيارات والحدّ الأدنى والأعلى والمطلوب، ويحسب السعر؛ والثيم لا يحسب سعر الإضافات. سطران لهما المتغير نفسه وإضافات أو ملاحظة مختلفة سطران منفصلان، ومفتاح السطر `item.key`.
- **حقل الكمية:** يأخذ `min` و`step` و`max` من `product.min_quantity` و`product.quantity_step` و`product.max_quantity`. المنتج الذي يُباع بالوزن كميته عدد صحيح من `product.unit`.
- **طلب مسبق:** `product.preorder` صحيح يعني أن المنتج يُباع ولو نفد مخزونه؛ يعرض الثيم الإشعار وتاريخ `product.preorder_expected_on` إن وُجد.
- **المرشّحات:** صفحة التصنيف تقبل في العنوان `filter.<key>` بالصيغة `filter.<key>=<قيمة>` (ولرقم `filter.<key>.min` و`filter.<key>.max`)؛ ونموذج GET يرسل حقول `filter.param` يرشّح وحده. مفتاح غير مرشّح للتصنيف يُهمَل.
- **الجدولة:** منتج له `publish_at` أو `unpublish_at` يظهر في الثيم ويغيب بمرور الوقت من غير أن يتغيّر شيء في الثيم؛ وذاكرة الصفحات تُحدَّث عند الدقيقة نفسها.

## إضافة م24 (الضريبة)

- `shop.taxes_included` و`cart.taxes_included`: منطقيان، صحيحان فقط حين يكون المتجر مسجَّلًا في الضريبة وأسعاره تشملها، ويكتب الثيم منهما «شامل الضريبة». إضافتان لا تكسران ثيمًا قائمًا (الثيم القديم لا يقرؤهما). **لا `cart.total_tax`:** مجموع الضريبة يحتاج التوصيل وهو غير معروف في صفحة السلة؛ سطر الضريبة الكامل في صفحة الإتمام وحالة الطلب. الاختبار: `test/themes/taxes-included.test.ts`.

## إضافة م27 (التقييمات)

المصدر هو المواصفة 18.15. إضافات على العقد 1 لا تكسر ثيمًا كُتب قبلها.

| الكائن | ما أُضيف |
| --- | --- |
| `product` | `rating` (له `average` بمنزلة عشرية واحدة و`count` و`stars`، ولا يكون لمنتج بلا تقييم ظاهر)، و`reviews` (المعتمدة وحدها، الأحدث أولًا، تُقسَّم بـ`{% paginate %}`، وفي الواحد `id` و`rating` و`title` و`body` و`author` و`reply` و`date` و`photos` و`stars`)، و`rating_json_ld` (البيانات المنظَّمة، وتكون فارغة بلا تقييم) |
