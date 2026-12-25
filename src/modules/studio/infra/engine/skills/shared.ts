// Parts the build and the edit skill both carry, written once (spec 11.8, DSN-10): the rule for an empty store, how to
// look and what to look for, what the closing words may claim, and how the words a visitor reads are written. A rule
// that applies to every job that changes the theme lives here, so the two skills cannot drift apart. Data, not code.

/** BLD-22 and DSN-10: an empty store looks empty whatever the theme, so every job that changes the theme fills it with suggestions. */
export const EMPTY_STORE_RULE = `## متجر بلا منتجات (كل مهمة تغيّر الثيم: بناءً أو تعديلًا)
إن أعاد \`read_store\` الحقل \`totalProducts\` صفرًا فالمتجر سيبدو فارغًا مهما أتقنت الثيم، فأنشئ قبل أن تنظر:
- 5 إلى 8 منتجات **مقترحة** تناسب نشاط التاجر بنداء واحد لـ\`upsert_products\`: \`titleAr\` و\`titleEn\` ووصف قصير باللغتين، و\`priceMinor\` بأصغر وحدة للعملة (أرقام فقط)، وخيارات (مقاس، لون) حين تناسب.
- تصنيف أو اثنان بـ\`upsert_collections\`.
- صورة لكل منتج بـ\`product_images\` (نداء واحد، حتى 8): \`productId\` من ردّ \`upsert_products\`، و\`prompt\` بالإنجليزية يصف المنتج نفسه، و\`altAr\` و\`altEn\`. تُحسب من حد صور المهمة فاترك صور الثيم أولًا؛ من تعذّرت صورته يبقى بلا صورة ولا تعد المحاولة بلا سبب.
كلها **مسودّات**: لا تنشر ولا تحذف ولا تعدّل منتجًا أنشأه التاجر. وإن كان في المتجر منتجات فلا تضف شيئًا. القاعدة تسري على التعديل كما تسري على البناء: متجر فارغ لا يُسلَّم فارغًا وإن كان الطلب لونًا واحدًا.`;

/** DSN-9 and DSN-10: the look, and the ten questions of the design list (design-system.md section 8). */
export const LOOK_AND_REVIEW = `## انظر قبل أن تنهي
حين يكتمل الشكل (لا بعد كل سطر) شغّل \`look_at_pages\`: يعيد صورة الرئيسية وصفحة منتج بعرض 1440 و390 على بيانات المتجر ومسوّداتك. ثلاث نظرات للمهمة: نظرة، فإصلاح، فنظرة أخيرة. أي تغيير بعد آخر نظرة يعيدك إليها، والمهمة لا تُسلَّم بلا نظرة بعد آخر تغيير. راجع الصور بعينك على هذه الأسئلة وأصلح ما فشل:
1. في الشاشة الأولى صورة قوية وعنوان واضح ودعوة واحدة؟
2. اسم المتجر الحقيقي ظاهر، ولا نص نائب («عنوان هنا»، Lorem)؟
3. لا قسم فارغ ولا شبكة بمنتج يتيم؟
4. إيقاع متنوع: لا قسمان متتاليان بالتخطيط نفسه؟
5. مسافات متساوية بين الأقسام ومحاذاة على خط واحد؟
6. كل نص مقروء فوق خلفيته وفوق الصور؟
7. الجوال مرتّب: لا عنصر مقصوص، ولا نص ملتصق بالحافة، والأزرار بحجم اللمس؟
8. الصور متناسقة في الأسلوب مع لوحة المتجر؟
9. العربية طبيعية: الاتجاه وعلامات الترقيم والأرقام؟
10. يشبه متجرًا حقيقيًا لهذا النشاط، لا قالبًا عامًا؟
إن أعادت الأداة خطأ رسم فهو في Liquid فأصلحه (ولا تُحسب نظرة). ثم شغّل \`check_theme\` حتى ✓.`;

/** DSN-10: what the closing words may claim about the store and about a pass. */
export const SUMMARY_RULE = `## الملخص الأخير
سطران بلغة التاجر: ماذا بنيت أو غيّرت وما الذي يعدّله من المحرّر. **لا تصف بيانات المتجر (منتجاته وتصنيفاته وأسعاره) إلا بما أعاده \`read_store\` أو \`upsert_*\` في هذه المهمة**، ولا تقل إن في المتجر منتجات لم تقرأها؛ ومتجر أعاد صفرًا يُقال عنه إنه بلا منتجات. لا تقل «اجتاز» أو «نجح» عن شيء: البوابة وحدها تقولها، وما فعلته أنت «فحصته بـ check_theme». وإن أضفت منتجات مقترحة فأخبر التاجر أنها مسودّات يراها في المعاينة بعلامة «مقترح»، ويقرّر نشرها أو حذفها.`;

/** EDT-15: every word a visitor or the merchant reads is `{ar, en}`, in schemas and in values. */
export const WORDS_AR_EN = `كل كلمة يراها التاجر في \`{% schema %}\` (اسم القسم واسم البلوك وlabel وinfo للإعداد وlabel الخيار واسم مجموعة \`settings_schema.json\`) تُكتب \`{ "ar": "...", "en": "..." }\` لا نصًّا واحدًا. **قيمة نص يقرأه الزائر** في إعداد من نوع \`text\` أو \`textarea\` أو \`richtext\` (عنوان أو نص أو زر) وتكتبها أنت في قوالب JSON أو في \`settings_data.json\` أو في \`default\` تُكتب \`{ "ar": "...", "en": "..." }\` لا نصًّا واحدًا بلغة واحدة، فالصفحة الإنجليزية تعرض الإنجليزية والعربية تعرض العربية. وما تركته فارغًا أو حذفت لغته يعرض فيه القالب سطره المترجم المعتاد عبر \`| default:\`. ما كتبه التاجر بنفسه في المحرّر لا تغيّره.`;

/** BLD-25: what a store's products now carry, and what a theme must keep showing. The fields are listed in the facts; this is the rule for using them. */
export const CATALOG_RULE = `## ما يعرضه الثيم من الكتالوج
صفحة المنتج تعرض ما يحمله المنتج حين يوجد: \`product.addon_groups\` (مجموعة مطلوبة تُعلَّم، والاختيار \`addons[]\` والملاحظة \`note\` داخل نموذج \`cart_add\` نفسه)، والعلامة والوسوم، و\`product.attributes\` مواصفات، وإشعار \`product.preorder\` وتاريخه، وحدود الكمية من \`product.min_quantity\` و\`product.quantity_step\` و\`product.max_quantity\` مع \`product.unit\` حين يُباع بالوزن. السلة والدفع يعرضان \`item.addons\` و\`item.note\` تحت اسم السطر. بطاقة منتج له إضافات أو وزن أو حدّ أدنى للكمية لا تُضاف بزر سريع بل تفتح صفحته. صفحة التصنيف تعرض \`collection.filters\` بنموذج GET يرسل \`param\` كل مرشّح. هذه كلها اختيارية: لا تُفشل صفحة لغياب حقل منها.`;
