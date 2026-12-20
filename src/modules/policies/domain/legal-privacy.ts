// DRAFT: platform privacy policy (Arabic and English).
// STATUS: a draft awaiting review by the owner and a lawyer. A fixed text that
// WE review and ship with the program (spec 14); the AI never writes it.
// It MUST keep saying that the merchant's content is sent to model and image
// providers (spec 14): test/content/legal-pages.test.ts holds that line.
import type { LegalDocument } from './legal-types.ts';

export const PRIVACY: LegalDocument = {
  ar: {
    title: 'سياسة الخصوصية',
    updated: 'مسودة للمراجعة',
    sections: [
      {
        heading: '1. ما نجمعه',
        paragraphs: [
          'من التاجر: البريد الإلكتروني وكلمة المرور (مشفّرة بلا إمكان استرجاعها) وبيانات المتجر وما يضيفه من منتجات ونصوص وصور وملفات.',
          'من متسوّقي المتجر: ما يدخلونه عند الطلب (الاسم والجوال والعنوان) أو في نماذج المتجر. يحتفظ بها المتجر لتنفيذ الطلب، والتاجر هو المسؤول عنها تجاه عملائه.',
          'سجلات تشغيلية بلا بيانات شخصية، وأرقام وقياسات استعمال بمعرّفات فقط لا بأسماء ولا أرقام جوال.',
        ],
      },
      {
        heading: '2. مزوّدو النماذج والصور',
        paragraphs: [
          'لنبني متجرك ونعدّله بالذكاء الاصطناعي، يُرسل محتوى التاجر (ما يكتبه من وصف ورسائل وما يرفعه من صور وملفات، وبيانات المنتجات والصفحات اللازمة للمهمة) إلى مزوّدي النماذج والصور الذين نتعامل معهم، وتعالجه خوادمهم لإنتاج النتيجة.',
          'لا نرسل إليهم كلمات المرور ولا بيانات الدفع. تجنّب كتابة بيانات شخصية حساسة لعملائك في طلباتك إلى المساعد.',
        ],
      },
      {
        heading: '3. كيف نستعمل البيانات',
        paragraphs: ['نستعملها لتشغيل المنصة وتقديم الخدمة وحماية الحسابات ومنع إساءة الاستعمال وتحسين المنتج بمقاييس مجمّعة. لا نبيع البيانات الشخصية.'],
      },
      {
        heading: '4. المزوّدون الآخرون',
        paragraphs: ['نستعين بمزوّدي استضافة وبريد إلكتروني وتخزين وتنبيهات لتشغيل الخدمة، ولا يصلهم من البيانات إلا ما يلزم لعملهم.'],
      },
      {
        heading: '5. مدة الاحتفاظ',
        paragraphs: [
          'رسائل نماذج المتجر تُحفظ 12 شهرًا ثم تُحذف. عند إغلاق متجر تُمسح بياناته الشخصية وملفاته بعد مدة محددة. تُحذف سجلات التشغيل بعد مدة قصيرة.',
        ],
      },
      {
        heading: '6. حقوقك',
        paragraphs: [
          'يجوز لك طلب نسخة من بياناتك أو تصحيحها أو حذفها. للتاجر تصدير بيانات متجره من لوحة التحكم. ولمتسوّق المتجر أن يطلب من التاجر مسح بياناته، وللتاجر أن يطلب منّا تنفيذ المسح.',
        ],
      },
      {
        heading: '7. الأمان',
        paragraphs: ['نعزل بيانات كل متجر عن غيره، ونشفّر الاتصال، ونحصر الوصول الإداري. لا يوجد نظام آمن تمامًا، وسنبلغك بما يلزم عند وقوع حادث يمسّ بياناتك.'],
      },
      {
        heading: '8. التعديل والتواصل',
        paragraphs: ['قد نعدّل هذه السياسة وننبّه إلى التعديل الجوهري. للاستفسار تواصل معنا عبر وسائل الدعم المعلنة في المنصة.'],
      },
    ],
  },
  en: {
    title: 'Privacy Policy',
    updated: 'Draft for review',
    sections: [
      {
        heading: '1. What we collect',
        paragraphs: [
          'From the merchant: e-mail address, password (hashed, never recoverable), store details, and the products, texts, pictures and files they add.',
          'From a store\'s shoppers: what they enter when ordering (name, phone, address) or in the store\'s forms. The store keeps it to fulfil the order, and the merchant is responsible for it towards their customers.',
          'Operational logs without personal data, and usage figures kept as ids only, never names or phone numbers.',
        ],
      },
      {
        heading: '2. Model and image providers',
        paragraphs: [
          'To build and change your store with AI, the merchant\'s content (what they write as descriptions and messages, the pictures and files they upload, and the product and page data a task needs) is sent to the model and image providers we work with, and their servers process it to produce the result.',
          'We do not send them passwords or payment details. Avoid typing sensitive personal data about your customers into your requests to the assistant.',
        ],
      },
      {
        heading: '3. How we use data',
        paragraphs: ['To run the platform, provide the service, protect accounts, prevent abuse and improve the product with aggregate measures. We do not sell personal data.'],
      },
      {
        heading: '4. Other providers',
        paragraphs: ['We use hosting, e-mail, storage and alerting providers to run the service; they receive only what their work needs.'],
      },
      {
        heading: '5. How long we keep data',
        paragraphs: [
          'Messages from a store\'s forms are kept for 12 months and then deleted. When a store is closed, its personal data and files are erased after a set period. Operational logs are deleted after a short time.',
        ],
      },
      {
        heading: '6. Your rights',
        paragraphs: [
          'You may ask for a copy of your data, to correct it or to delete it. A merchant can export their store\'s data from the dashboard. A shopper can ask the merchant to erase their data, and the merchant can ask us to carry it out.',
        ],
      },
      {
        heading: '7. Security',
        paragraphs: ['We keep each store\'s data separate from the others, encrypt connections and restrict administrative access. No system is perfectly secure; we will tell you what is needed if an incident affects your data.'],
      },
      {
        heading: '8. Changes and contact',
        paragraphs: ['We may change this policy and will give notice of material changes. For questions, contact us through the support channels shown in the platform.'],
      },
    ],
  },
};
