// The words of the shopper erasure card (spec 17, SEC-10), in the sales settings: the owner's alone.
import type { Sentence } from './common.ts';

export const ERASURE = {
  'erase.title': { ar: 'محو بيانات زبون', en: 'Erase a shopper’s data' },
  'erase.hint': { ar: 'يستبدل الاسم والجوال والبريد والعنوان في كل طلباته بقيمة لا تدل على أحد. تبقى المبالغ والبنود والسجل. لا رجعة فيه.', en: 'Replaces the name, phone, email and address in all their orders with a value that names nobody. Amounts, lines and history stay. This cannot be undone.' },
  'erase.phone': { ar: 'جوال الزبون', en: 'Shopper’s phone' },
  'erase.err.phone': { ar: 'اكتب رقم الجوال.', en: 'Write the phone number.' },
  'erase.start': { ar: 'امحُ بياناته', en: 'Erase their data' },
  'erase.ask': { ar: 'تأكيد: تُمحى بيانات صاحب هذا الرقم من كل طلباته نهائيًّا.', en: 'Confirm: this number’s owner will be erased from all their orders for good.' },
  'erase.confirm': { ar: 'نعم، امحُ نهائيًّا', en: 'Yes, erase for good' },
  'erase.done': { ar: 'مُحيت بيانات الزبون من {count} طلبًا', en: 'The shopper’s data was erased from {count} orders' },
} as const satisfies Readonly<Record<string, Sentence>>;
