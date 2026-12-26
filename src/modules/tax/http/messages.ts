// What a person reads for each refusal of the tax module (spec 15, 18.8). The codes are stable English for machines.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const TAX_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'tax.rate_invalid': 'النسبة رقم من 0 إلى 100 وبخانتين عشريتين على الأكثر',
    'tax.currency_unsupported': 'الضريبة تُفرض بالريال السعودي والجنيه المصري فقط، وعملة متجرك غير ذلك',
    'tax.country_mismatch': 'دولة الضريبة تتبع عملة المتجر: الريال للسعودية والجنيه لمصر',
    'tax.number_invalid': 'الرقم الضريبي غير صالح: في السعودية خمسة عشر رقمًا تبدأ بـ3 وتنتهي بـ3، وفي مصر تسعة أرقام',
    'tax.seller_required': 'اكتب اسم البائع القانوني وعنوانه بالعربية لتسجيل المتجر',
    'tax.text_too_long': 'نص البائع أطول من 300 حرف',
    'tax.invoice_not_found': 'الفاتورة غير موجودة',
    'tax.credit_note_not_found': 'الإشعار الدائن غير موجود',
    'tax.cursor_invalid': 'مؤشر الصفحة غير صالح',
    'tax.limit_invalid': 'حجم الصفحة غير صالح',
    'tax.class_invalid': 'صنف الضريبة قياسي أو معفى',
    'tax.credit_exceeds': 'الإشعارات الدائنة لا تزيد على الفاتورة',
    'tax.document_immutable': 'الفاتورة والإشعار الدائن لا يُعدَّلان ولا يُحذفان',
  },
  en: {
    'tax.rate_invalid': 'The rate is a number from 0 to 100 with at most two decimals',
    'tax.currency_unsupported': 'Tax is charged in Saudi riyals and Egyptian pounds only, and your store uses another currency',
    'tax.country_mismatch': 'The tax country follows the store currency: riyal for Saudi Arabia, pound for Egypt',
    'tax.number_invalid': 'The tax number is not valid: fifteen digits starting and ending with 3 in Saudi Arabia, nine digits in Egypt',
    'tax.seller_required': 'Write the legal seller name and address in Arabic to register the store',
    'tax.text_too_long': 'The seller text is longer than 300 characters',
    'tax.invoice_not_found': 'The invoice does not exist',
    'tax.credit_note_not_found': 'The credit note does not exist',
    'tax.cursor_invalid': 'The page cursor is not valid',
    'tax.limit_invalid': 'The page size is not valid',
    'tax.class_invalid': 'The tax class is standard or exempt',
    'tax.credit_exceeds': 'Credit notes never add up to more than the invoice',
    'tax.document_immutable': 'An invoice and a credit note are never changed or removed',
  },
};
