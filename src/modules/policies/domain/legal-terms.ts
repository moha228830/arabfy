// DRAFT: platform terms of service (Arabic and English).
// STATUS: a draft awaiting review by the owner and a lawyer. It is a fixed text
// that WE review and ship with the program (spec 14, "policy pages"); the AI
// never writes or changes it. Do not treat it as final legal wording.
import type { LegalDocument } from './legal-types.ts';

export const TERMS: LegalDocument = {
  ar: {
    title: 'شروط الاستخدام',
    updated: 'مسودة للمراجعة',
    sections: [
      {
        heading: '1. من نحن وما الخدمة',
        paragraphs: [
          'Arabfy منصة تتيح للتاجر إنشاء متجر إلكتروني بالعربية وإدارته: منتجاته وطلباته وصفحاته. يساعده في ذلك مساعد ذكي يبني تصميم المتجر ونصوصه بناءً على ما يكتبه التاجر.',
          'باستعمال المنصة أو إنشاء حساب فيها، فإنك توافق على هذه الشروط. إن لم توافق فلا تستعمل المنصة.',
        ],
      },
      {
        heading: '2. الحساب',
        paragraphs: [
          'أنت مسؤول عن صحة بيانات حسابك وعن سرية كلمة المرور ورموز الاسترجاع، وعن كل ما يجري من حسابك. أبلغنا فورًا إن شككت في اختراقه.',
          'يجوز لنا قصر التسجيل على قائمة بريد مسموح بها، ومراجعة المتاجر قبل ظهورها للجمهور.',
        ],
      },
      {
        heading: '3. محتوى التاجر والمساعد الذكي',
        paragraphs: [
          'محتوى متجرك (النصوص والصور والمنتجات والبيانات) ملكك، وأنت مسؤول عنه وعن حقك في استعماله ونشره. تمنحنا ترخيصًا محدودًا لاستضافته وعرضه ومعالجته لتقديم الخدمة.',
          'يُرسل محتوى التاجر إلى مزوّدي النماذج والصور ليبنوا المتجر ويعدّلوه (تفاصيل ذلك في سياسة الخصوصية). ما ينتجه المساعد الذكي قد يخطئ؛ راجعه قبل النشر، فأنت المسؤول عما تنشره في متجرك.',
        ],
      },
      {
        heading: '4. الطلبات والمتسوّقون',
        paragraphs: [
          'العلاقة بين المتجر ومتسوّقيه علاقة بين التاجر وعملائه. التاجر هو البائع، وهو المسؤول عن أسعاره ومنتجاته وتوصيلها وسياسات الإرجاع عنده والتزاماته النظامية تجاه عملائه.',
          'المنصة لا تتسلم أموال الطلبات ولا تضمن إتمامها، ما لم يُنص صراحة على خدمة دفع.',
        ],
      },
      {
        heading: '5. الاستخدام المقبول',
        paragraphs: ['يسري عليك ما في سياسة الاستخدام المقبول، وهي جزء من هذه الشروط.'],
      },
      {
        heading: '6. الباقات والحدود',
        paragraphs: ['لكل باقة حدود (مثل عدد الطلبات وحصة البناء بالذكاء). نعرض حدودك في لوحة التحكم، ويجوز لنا تعديل الباقات بإشعار معقول.'],
      },
      {
        heading: '7. التوقف والإغلاق',
        paragraphs: [
          'يجوز لك إغلاق متجرك في أي وقت. بعد إغلاقه تُمسح البيانات الشخصية والملفات المرتبطة به بعد مدة محددة، ويبقى اسمه الفرعي محجوزًا مدة.',
          'يجوز لنا إيقاف متجر أو حساب يخالف هذه الشروط أو سياسة الاستخدام المقبول، مع إخبارك بالسبب متى أمكن.',
        ],
      },
      {
        heading: '8. إخلاء المسؤولية وحدودها',
        paragraphs: [
          'نقدّم الخدمة كما هي، ونبذل جهدنا لاستمرارها وسلامتها دون ضمان خلوّها من الانقطاع أو الخطأ. وفي الحدود التي يسمح بها النظام، لا نتحمل الخسائر غير المباشرة أو فوات الربح.',
        ],
      },
      {
        heading: '9. التعديل والتواصل',
        paragraphs: ['قد نعدّل هذه الشروط، وننبّه إلى التعديل الجوهري قبل سريانه. للاستفسار تواصل معنا عبر وسائل الدعم المعلنة في المنصة.'],
      },
    ],
  },
  en: {
    title: 'Terms of Service',
    updated: 'Draft for review',
    sections: [
      {
        heading: '1. Who we are and what the service is',
        paragraphs: [
          'Arabfy is a platform that lets a merchant build and run an online store in Arabic: products, orders and pages. An AI assistant helps by building the store design and texts from what the merchant writes.',
          'By using the platform or creating an account you agree to these terms. If you do not agree, do not use the platform.',
        ],
      },
      {
        heading: '2. Your account',
        paragraphs: [
          'You are responsible for the accuracy of your account details, for keeping your password and recovery codes secret, and for everything done from your account. Tell us at once if you suspect it was taken over.',
          'We may limit sign-up to an allow-list of e-mail addresses and review stores before they are shown to the public.',
        ],
      },
      {
        heading: '3. Merchant content and the AI assistant',
        paragraphs: [
          'The content of your store (texts, pictures, products, data) is yours, and you are responsible for it and for your right to use and publish it. You give us a limited licence to host, show and process it to provide the service.',
          'Merchant content is sent to model and image providers so that they can build and change the store (see the Privacy Policy). What the AI assistant produces can be wrong; review it before publishing, because you are responsible for what your store publishes.',
        ],
      },
      {
        heading: '4. Orders and shoppers',
        paragraphs: [
          'The relationship between a store and its shoppers is between the merchant and the merchant\'s customers. The merchant is the seller and is responsible for prices, products, delivery, return policies and legal duties to their customers.',
          'The platform does not receive order payments and does not guarantee that an order is completed, unless a payment service is expressly offered.',
        ],
      },
      {
        heading: '5. Acceptable use',
        paragraphs: ['The Acceptable Use Policy applies to you and is part of these terms.'],
      },
      {
        heading: '6. Plans and limits',
        paragraphs: ['Each plan has limits (such as the number of orders and the AI build allowance). We show your limits in the dashboard and may change plans with reasonable notice.'],
      },
      {
        heading: '7. Suspension and closing',
        paragraphs: [
          'You may close your store at any time. After it is closed, the personal data and files tied to it are erased after a set period, and its subdomain stays reserved for a time.',
          'We may suspend a store or an account that breaks these terms or the Acceptable Use Policy, and will tell you why where we can.',
        ],
      },
      {
        heading: '8. Disclaimer and limits of liability',
        paragraphs: [
          'The service is provided as is. We work to keep it running and safe but do not promise it will be free of interruption or error. To the extent the law allows, we are not liable for indirect loss or lost profit.',
        ],
      },
      {
        heading: '9. Changes and contact',
        paragraphs: ['We may change these terms and will give notice of material changes before they apply. For questions, contact us through the support channels shown in the platform.'],
      },
    ],
  },
};
