// What a person reads for each refusal of the identity module (spec 15). The
// codes are stable English for machines; these are the sentences. /v1 answers
// them; /api (nobel's page) has its own words in the compat module.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const IDENTITY_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'auth.refused': 'البريد أو كلمة المرور أو الرمز غير صحيح',
    'auth.rate_limited': 'محاولات كثيرة، انتظر قليلًا ثم أعد المحاولة',
    'email.invalid': 'البريد الإلكتروني غير صالح',
    'password.too_short': 'كلمة المرور أقصر من الحد الأدنى (10 أحرف)',
    'password.too_long': 'كلمة المرور أطول من الحد الأقصى',
    'password.too_common': 'كلمة المرور شائعة جدًا، اختر غيرها',
    'password.same_as_email': 'كلمة المرور لا تكون مثل البريد',
    'session.invalid': 'انتهت الجلسة، سجّل الدخول من جديد',
    'identity.admin_only': 'هذا الإجراء لمدير المنصة فقط',
    'signup.invite_only': 'التسجيل بالدعوة حاليًا',
    'recovery.code_malformed': 'رمز الاستعادة 12 حرفًا، انسخه كما هو مكتوب في ورقتك',
    'email_confirmation.already_confirmed': 'تم تأكيد البريد من قبل',
    'email_confirmation.code_refused': 'الرمز غير صحيح أو انتهت صلاحيته',
    'email_confirmation.too_many_requests': 'طلبت رموزًا كثيرة، حاول بعد ساعة',
    'email_confirmation.send_failed': 'تعذّر إرسال الرمز الآن، حاول بعد قليل',
  },
  en: {
    'auth.refused': 'The e-mail, password or code is wrong',
    'auth.rate_limited': 'Too many attempts, wait a little and try again',
    'email.invalid': 'The e-mail address is not valid',
    'password.too_short': 'The password is shorter than the minimum (10 characters)',
    'password.too_long': 'The password is longer than the maximum',
    'password.too_common': 'That password is too common, choose another',
    'password.same_as_email': 'The password must not be the e-mail address',
    'session.invalid': 'Your session has ended, sign in again',
    'identity.admin_only': 'This action is for platform admins only',
    'signup.invite_only': 'Sign-up is by invitation for now',
    'recovery.code_malformed': 'A recovery code is 12 characters, copy it as written on your sheet',
    'email_confirmation.already_confirmed': 'The e-mail is already confirmed',
    'email_confirmation.code_refused': 'The code is wrong or has expired',
    'email_confirmation.too_many_requests': 'You asked for too many codes, try again in an hour',
    'email_confirmation.send_failed': 'The code could not be sent right now, try again shortly',
  },
};
