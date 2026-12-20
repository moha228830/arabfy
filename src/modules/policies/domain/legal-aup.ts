// DRAFT: platform acceptable use policy (Arabic and English).
// STATUS: a draft awaiting review by the owner and a lawyer. A fixed text that
// WE review and ship with the program (spec 14); the AI never writes it.
import type { LegalDocument } from './legal-types.ts';

export const ACCEPTABLE_USE: LegalDocument = {
  ar: {
    title: 'سياسة الاستخدام المقبول',
    updated: 'مسودة للمراجعة',
    sections: [
      {
        heading: '1. الغرض',
        paragraphs: ['تحدد هذه السياسة ما لا يجوز فعله في المنصة ولا في المتاجر التي تُنشأ عليها، وهي جزء من شروط الاستخدام.'],
      },
      {
        heading: '2. ما لا يجوز بيعه أو الترويج له',
        paragraphs: [
          'كل ما يمنعه النظام المطبّق على التاجر أو على متسوّقيه، ومنه السلع والخدمات غير المشروعة والمسروقة والمقلّدة والمخدرات والأسلحة والمواد المحظورة، وأي محتوى يستغل القاصرين.',
        ],
      },
      {
        heading: '3. الاحتيال وإساءة المتسوّقين',
        paragraphs: [
          'لا يجوز عرض منتج لا تنوي تسليمه، ولا انتحال هوية جهة أو شخص، ولا جمع بيانات المتسوّقين لغير إتمام طلباتهم، ولا إرسال رسائل مزعجة.',
        ],
      },
      {
        heading: '4. المحتوى',
        paragraphs: [
          'لا يجوز نشر محتوى مسيء أو عنيف أو تحريضي أو يخرق حقوق الملكية الفكرية للآخرين. يشمل ذلك ما يطلبه التاجر من المساعد الذكي أو ينتجه المساعد في متجره.',
        ],
      },
      {
        heading: '5. سلامة المنصة',
        paragraphs: [
          'لا يجوز محاولة اختراق المنصة أو تجاوز حدود الباقات أو عزل المتاجر، ولا إرهاق الخدمة بطلبات آلية مفرطة، ولا استعمال المساعد الذكي لإنتاج برمجيات ضارة.',
        ],
      },
      {
        heading: '6. الإنفاذ',
        paragraphs: [
          'عند المخالفة قد نحذف المحتوى أو نوقف المتجر أو الحساب، ونبلغ الجهات المختصة عند الاقتضاء. للإبلاغ عن مخالفة تواصل معنا عبر وسائل الدعم المعلنة في المنصة.',
        ],
      },
    ],
  },
  en: {
    title: 'Acceptable Use Policy',
    updated: 'Draft for review',
    sections: [
      {
        heading: '1. Purpose',
        paragraphs: ['This policy sets out what must not be done on the platform or in the stores built on it. It is part of the Terms of Service.'],
      },
      {
        heading: '2. What must not be sold or promoted',
        paragraphs: [
          'Anything the law that applies to the merchant or their shoppers forbids, including illegal, stolen or counterfeit goods and services, drugs, weapons and prohibited materials, and any content that exploits minors.',
        ],
      },
      {
        heading: '3. Fraud and abuse of shoppers',
        paragraphs: [
          'Do not list a product you do not intend to deliver, impersonate a person or organisation, collect shoppers\' data for anything other than completing their orders, or send spam.',
        ],
      },
      {
        heading: '4. Content',
        paragraphs: [
          'Do not publish abusive, violent or inciting content, or content that infringes the intellectual property of others. This covers what the merchant asks the AI assistant for and what the assistant produces in their store.',
        ],
      },
      {
        heading: '5. Platform safety',
        paragraphs: [
          'Do not try to break into the platform, get around plan limits or the separation between stores, overload the service with excessive automated requests, or use the AI assistant to produce harmful software.',
        ],
      },
      {
        heading: '6. Enforcement',
        paragraphs: [
          'If this policy is broken we may remove content, suspend a store or an account, and report to the authorities where needed. To report a violation, contact us through the support channels shown in the platform.',
        ],
      },
    ],
  },
};
