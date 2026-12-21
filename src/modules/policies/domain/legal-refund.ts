// DRAFT: platform refund policy (Arabic and English).
// STATUS: a draft awaiting review by the owner and a lawyer. A fixed text that
// WE review and ship with the program (spec 14); the AI never writes it.
// It says what is true of the first version: the platform collects no payment
// from merchants or shoppers (spec 1, the deferred list), so there is nothing of
// the platform's to refund. It must change when collection returns.
import type { LegalDocument } from './legal-types.ts';

export const REFUND: LegalDocument = {
  ar: {
    title: 'سياسة الاسترداد',
    updated: 'مسودة للمراجعة',
    sections: [
      {
        heading: '1. ما تدفعه للمنصة',
        paragraphs: ['في هذه النسخة لا تحصّل المنصة اشتراكًا ولا رسوم شحن رصيد من التاجر، فلا يوجد مبلغ مدفوع للمنصة يُسترد. رصيد الذكاء الشهري جزء من الباقة ولا يُباع ولا يُستردّ نقدًا.'],
      },
      {
        heading: '2. ما يدفعه المتسوّق للمتجر',
        paragraphs: [
          'الطلبات في متاجر المنصة تُدفع عند الاستلام أو بدفع يدوي يؤكده التاجر، والعلاقة فيها بين المتسوّق والتاجر. المنصة لا تحتجز أموالًا ولا تكون طرفًا في البيع، وسياسة الاسترداد والإرجاع لكل متجر يضعها التاجر في صفحات السياسات في متجره.',
        ],
      },
      {
        heading: '3. إذا بدأ التحصيل لاحقًا',
        paragraphs: ['إذا أضفنا تحصيل الاشتراكات أو شحن الرصيد، نحدّث هذه الصفحة بشروط الاسترداد قبل أول عملية دفع، وننبّه المستخدمين إلى ذلك.'],
      },
      {
        heading: '4. التواصل',
        paragraphs: ['لأي استفسار عن دفعة أو طلب تواصل معنا عبر وسائل الدعم المعلنة في المنصة.'],
      },
    ],
  },
  en: {
    title: 'Refund Policy',
    updated: 'Draft for review',
    sections: [
      {
        heading: '1. What you pay the platform',
        paragraphs: ['In this version the platform collects no subscription and no balance top-up from merchants, so there is no amount paid to the platform to refund. The monthly AI credit is part of the plan; it is not sold and is not refunded in cash.'],
      },
      {
        heading: '2. What a shopper pays a store',
        paragraphs: [
          'Orders in the stores on the platform are paid on delivery or by a manual payment the merchant confirms, and the relationship is between the shopper and the merchant. The platform holds no funds and is not a party to the sale. Each store’s refund and return policy is set by its merchant in the store’s policy pages.',
        ],
      },
      {
        heading: '3. If collection starts later',
        paragraphs: ['If we add subscription billing or balance top-ups, we will update this page with the refund terms before the first payment and tell users about it.'],
      },
      {
        heading: '4. Contact',
        paragraphs: ['For any question about a payment or an order, contact us through the support channels shown in the platform.'],
      },
    ],
  },
};
