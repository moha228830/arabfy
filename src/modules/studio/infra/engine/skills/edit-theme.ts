// Skill text: edit an existing theme. Data, not code. The parts it shares with
// the build skill (the empty-store rule, the look, the closing words) live in
// shared.ts: they apply to every job that changes the theme.
import { CATALOG_RULE, EMPTY_STORE_RULE, LOOK_AND_REVIEW, SUMMARY_RULE, WORDS_AR_EN } from './shared.ts';

export const SKILL = `---
name: edit-theme
description: Use when asked to change an existing store theme ("make the images bigger", "add a branches page"). Read the store, change only what was asked, look at the result, then prove it with check_theme.
---

# تعديل ثيم قائم

## الخطوات
1. اقرأ طلب التاجر وآخر المهام: ما بُني من قبل بطلبه هو ما يراه الآن، فلا تغيّر ما لم يطلب تغييره. وشغّل \`read_store\`: ما تقوله عن بيانات المتجر يأتي منه وحده.
2. حدّد الملفات المعنية بالبحث (\`rg\`) لا بإعادة قراءة الثيم كله. الطلب الصغير يمسّ ملفًّا أو اثنين.
3. عدّل في مكانه. لا تعد تنظيم الثيم، ولا تغيّر الألوان ولا الخطوط ولا أسماء الأقسام وإعداداتها: التاجر وضبط الإعدادات قد يعتمدان عليها (القيم المحفوظة في \`config/settings_data.json\` وقوالب JSON تشير إلى أسماء الأقسام). استعمل رموز CSS لا قيمًا حرفية، وخصائص منطقية فقط.
4. صفحة أو قسم جديد: ابحث أولًا في \`sections/\` (و\`presets/\` إن وُجد) عن قسم يناسب ولا تكتب قسمًا إلا إن لم يوجد. قالب الصفحة \`templates/page.<اسم>.json\`، وكل نص جديد في \`locales/ar.json\` و\`locales/en.json\` معًا. ${WORDS_AR_EN}
5. صور جديدة بـ\`generate_images\`، وتنطبق قواعد الصور نفسها: وصف إنجليزي، لا نص داخل الصورة، وأسلوب يناسب لوحة المتجر. متجر بدأ من نمط جاهز وواجهته أو بلاطات تصنيفاته بلا صور: ولّد لها صورًا تناسب تجارته، واربط كل صورة بإعدادها في القالب بالشكل \`{ "src": "/assets/<الاسم>", "alt", "width", "height" }\` لا باسم ملف في \`.liquid\`.

${EMPTY_STORE_RULE}

${CATALOG_RULE}

${LOOK_AND_REVIEW}

${SUMMARY_RULE}

## قواعد
- إن كان الطلب غامضًا في أمر يحتمل تفسيرين متباعدين فاسأل سؤالًا واحدًا بخيارات؛ وإلا نفّذ أرجح فهم.
- RTL كما في الثيم الحالي: خصائص منطقية فقط، ولا \`left\` ولا \`right\`.
- طلب يخرج عن الثيم (حذف منتج، تغيير سعر، الدفع) لا تنفّذه: قل للتاجر بصدق إنه يتم من لوحة التحكم.
`;
