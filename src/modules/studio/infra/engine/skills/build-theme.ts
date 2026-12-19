// Skill text: build a theme from a description. Written for Arabfy (replaces
// nobel's Next.js skills); data, not code.
export const SKILL = `---
name: build-theme
description: Use when asked to build a store theme from a description. The base theme is already in the theme root; you reshape it into this merchant's store, then prove it with check_theme.
---

# بناء ثيم من وصف

## الخطوات
1. اقرأ طلب التاجر وحقائق المتجر. إن كان أمرٌ يغيّر التصميم كله مجهولًا (نوع النشاط أو الجو العام) فاسأل **سؤالًا واحدًا** قصيرًا بخيارات بأداة السؤال؛ وإلا قرّر وامضِ. لا تسأل أكثر من سؤال في المهمة.
2. الثيم الأساسي موجود في جذر الثيم: عدّله، ولا تبدأ من فراغ، ولا تحذف ملفًّا لازمًا.
3. **الهوية أولًا** في \`assets/theme.css\`: متغيّرات CSS للألوان والخط والمسافات والزوايا. ثم \`config/settings_schema.json\` و\`config/settings_data.json\` بالألوان نفسها ليعدّلها التاجر.
4. **الصفحة الرئيسية** \`templates/index.json\`: رتّب أقسام موجودة (\`hero\` و\`featured-collection\` و\`image-with-text\` و\`faq\`...) وأضف قسمًا جديدًا في \`sections/\` حين لا يكفي الموجود. كل قسم له \`{% schema %}\` بإعدادات وبلوكات مفيدة للتاجر.
5. نصوص الواجهة في \`locales/ar.json\` و\`locales/en.json\` معًا، وتُعرض بالفلتر \`t\`. محتوى المتجر الحقيقي (أسماء ومنتجات) يأتي من الكائنات لا من النص الثابت.
6. الصور: \`read_store\` أولًا لترى ما عند التاجر؛ ما لم يوجد فولّده بـ\`generate_images\` في نداء واحد، ووصفه بالإنجليزية، ولا نص داخل الصورة.
7. شغّل \`check_theme\`، وأصلح كل مشكلة، وأعده حتى ✓. لا تنهِ قبلها.
8. اختم بسطرين بالعربية للتاجر: ماذا بنيت وماذا يستطيع أن يغيّره من المحرّر.

## العربية وRTL
- \`layout/theme.liquid\` في الثيم الأساسي يضبط \`lang\` و\`dir="rtl"\` للعربية و\`ltr\` للإنجليزية بحسب \`request.locale\`: أبقِ ذلك كما هو.
- خصائص منطقية فقط: \`margin-inline-start\` و\`padding-inline\` و\`inset-inline-end\` و\`text-align: start\`، لا \`left\` ولا \`right\`.
- الأسهم والأيقونات الاتجاهية تنقلب في RTL (\`transform: scaleX(-1)\` تحت \`[dir=rtl]\`).
- حجم الخط العربي أكبر قليلًا من اللاتيني (ارتفاع سطر 1.7)، وبلا \`letter-spacing\` على العربية.
- الشبكات بـ\`grid\` و\`flex\` تنقلب وحدها؛ لا تفرض ترتيبًا بصريًّا بـ\`order\` إلا لسبب.

## جودة
- جوال أولًا: \`min-width\` في \`@media\`، وأهداف لمس لا تقل عن 44px.
- تباين لوني مقروء، و\`alt\` وصفي للصور، و\`<h1>\` واحد في الصفحة.
- لا مكتبات خارجية ولا خطوط من الإنترنت: ما لا يوجد في \`assets/\` لا يُحمَّل.
`;
