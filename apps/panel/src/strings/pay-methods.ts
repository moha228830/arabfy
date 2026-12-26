// The words of the payment methods screen (spec 18.3): each method, its switch, its limits and its fee. Written in
// both languages at once; Arabic has no Latin letter in it (the catalogue test).
import type { Sentence } from './common.ts';

export const PAY_METHODS = {
  'pmethods.title': { ar: 'طرق الدفع', en: 'Payment methods' },
  'pmethods.hint': { ar: 'يرى المشتري الطرق المفعّلة التي يقع مجموع طلبه في حدودها فقط. الحدود تُقاس على مجموع الطلب قبل رسم الطريقة.', en: 'Shoppers see only the methods that are on and whose limits hold their order total. Limits are measured on the total before the method’s own fee.' },
  'pmethod.cod': { ar: 'الدفع عند الاستلام', en: 'Cash on delivery' },
  'pmethod.manual': { ar: 'دفع يدوي (تحويل)', en: 'Manual payment (transfer)' },
  'pmethod.card': { ar: 'بطاقة', en: 'Card' },
  'pmethods.enabled': { ar: 'مفعّلة', en: 'On' },
  'pmethods.min': { ar: 'أقل مجموع للطلب', en: 'Smallest order total' },
  'pmethods.max': { ar: 'أعلى مجموع للطلب', en: 'Largest order total' },
  'pmethods.limit.hint': { ar: 'اتركه فارغًا بلا حد.', en: 'Leave empty for no limit.' },
  'pmethods.fee': { ar: 'الرسم', en: 'Fee' },
  'pmethods.fee.hint': { ar: 'يُضاف إلى مجموع الطلب. اتركه فارغًا بلا رسم.', en: 'Added to the order total. Leave empty for no fee.' },
  'pmethods.manual.note': { ar: 'لا تُعرض للمشتري قبل أن تكتب تعليمات الدفع أعلاه.', en: 'Not shown to shoppers until you write the payment instructions above.' },
  'pmethods.card.note': { ar: 'يتطلب بوابة دفع مفعّلة. ثبّتها وفعّلها من التطبيقات.', en: 'Needs an enabled payment gateway. Install and enable one from Apps.' },
  'pmethods.save': { ar: 'احفظ طرق الدفع', en: 'Save the payment methods' },
  'pmethods.saved': { ar: 'حُفظت طرق الدفع', en: 'Payment methods saved' },
  'pmethods.err.amount': { ar: 'اكتب مبلغًا صحيحًا، مثل 10 أو 10.50.', en: 'Write a valid amount, such as 10 or 10.50.' },
  'pmethods.err.range': { ar: 'الحد الأعلى لا يقل عن الأدنى.', en: 'The largest total cannot be below the smallest.' },
} as const satisfies Readonly<Record<string, Sentence>>;
