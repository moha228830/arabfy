import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const LOYALTY_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'loyalty.settings_invalid': 'إعدادات الولاء غير صالحة',
    'loyalty.customer_not_found': 'العميل غير موجود',
    'loyalty.points_invalid': 'النقاط عدد صحيح غير صفر',
    'loyalty.reason_required': 'اكتب سبب التعديل (حتى 300 حرف)',
    'loyalty.balance_too_low': 'الرصيد لا يكفي لهذا الخصم',
    'loyalty.not_verified': 'لا تُستعمل النقاط إلا بعد تأكيد رقم جوالك',
    'loyalty.balance_changed': 'تغيّر رصيد النقاط، أعد المحاولة',
    'loyalty.not_yet': 'برنامج النقاط يعمل حين يستطيع المشتري الدخول إلى حسابه، وهو قيد البناء',
  },
  en: {
    'loyalty.settings_invalid': 'The loyalty settings are not valid',
    'loyalty.customer_not_found': 'Customer not found',
    'loyalty.points_invalid': 'Points are a whole number other than zero',
    'loyalty.reason_required': 'Write why you are adjusting (up to 300 characters)',
    'loyalty.balance_too_low': 'The balance does not cover this deduction',
    'loyalty.not_verified': 'Points can be used only after your phone number is verified',
    'loyalty.balance_changed': 'The points balance changed. Try again',
    'loyalty.not_yet': 'The points programme opens once shoppers can sign in to their accounts, which is being built',
  },
};
