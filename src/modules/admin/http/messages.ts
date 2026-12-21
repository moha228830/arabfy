// What a person reads for each refusal of the admin module (spec 15). Codes are stable English;
// these are the sentences. The admin page speaks both languages, and so does the catalogue.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const ADMIN_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'admin.reason_required': 'اكتب سببًا واضحًا للدخول إلى المتجر',
    'admin.mfa_required': 'أدخل رمز التحقق بخطوتين',
    'admin.mfa_invalid': 'رمز التحقق غير صحيح، أو استُعمل من قبل. انتظر الرمز التالي وأعد المحاولة',
    'admin.page_invalid': 'رقم الصفحة أو حجمها غير صالح',
    'admin.status_invalid': 'الحالة غير معروفة',
    'admin.cap_invalid': 'الحد اليومي غير صالح',
    'admin.request_not_found': 'الطلب غير موجود',
    'admin.plan_reason_required': 'اكتب سببًا واضحًا لتغيير الباقة',
    'admin.plan_unchanged': 'المتجر على هذه الباقة بالفعل',
    'admin.plan_no_owner': 'لا حساب مالك لهذا المتجر ليُغيَّر له',
  },
  en: {
    'admin.reason_required': 'Write a clear reason for entering the store',
    'admin.mfa_required': 'Enter the two-step code',
    'admin.mfa_invalid': 'The code is wrong or was already used. Wait for the next one and try again',
    'admin.page_invalid': 'The page number or size is not valid',
    'admin.status_invalid': 'That status is not known',
    'admin.cap_invalid': 'The daily limit is not valid',
    'admin.request_not_found': 'That request does not exist',
    'admin.plan_reason_required': 'Write a clear reason for changing the plan',
    'admin.plan_unchanged': 'The store is on this plan already',
    'admin.plan_no_owner': 'This store has no owner account to change',
  },
};
