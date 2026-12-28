import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const AFFILIATE_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'affiliates.not_found': 'المسوّق غير موجود',
    'affiliates.name_required': 'اكتب اسم المسوّق',
    'affiliates.rate_invalid': 'النسبة من 0 إلى 100 بمنزلتين',
    'affiliates.email_invalid': 'البريد غير صالح',
    'affiliates.phone_invalid': 'رقم الجوال غير صالح',
    'affiliates.code_invalid': 'الرمز من 3 إلى 32: حروف إنجليزية صغيرة وأرقام و - و _',
    'affiliates.code_taken': 'هذا الرمز مستعمل',
    'affiliates.settings_invalid': 'إعدادات العمولة غير صالحة',
    'affiliates.reference_too_long': 'المرجع أطول من 120 حرفًا',
    'affiliates.date_invalid': 'تاريخ الدفع غير صالح',
    'affiliates.nothing_payable': 'لا يوجد مبلغ مستحق للدفع الآن',
  },
  en: {
    'affiliates.not_found': 'Affiliate not found',
    'affiliates.name_required': 'Write the affiliate name',
    'affiliates.rate_invalid': 'The rate is 0 to 100 with up to two decimals',
    'affiliates.email_invalid': 'The e-mail is not valid',
    'affiliates.phone_invalid': 'The phone number is not valid',
    'affiliates.code_invalid': 'The code is 3 to 32 lowercase letters, digits, - or _',
    'affiliates.code_taken': 'This code is already used',
    'affiliates.settings_invalid': 'The commission settings are not valid',
    'affiliates.reference_too_long': 'The reference is longer than 120 characters',
    'affiliates.date_invalid': 'The payment date is not valid',
    'affiliates.nothing_payable': 'Nothing is payable now',
  },
};
