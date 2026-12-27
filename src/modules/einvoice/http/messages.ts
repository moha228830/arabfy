// What a person reads for each refusal of the e-invoicing module (spec 18.9). The codes are stable English for machines. Each says what
// failed and what to do; ZATCA's own messages are shown beside them as ZATCA wrote them.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const EINVOICE_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'einvoice.not_eligible': 'الفوترة الإلكترونية لهيئة الزكاة للمتاجر السعودية المسجّلة في ضريبة القيمة المضافة. سجّل متجرك في الضريبة (بالريال السعودي) من شاشة الضريبة أولًا',
    'einvoice.details_invalid': 'بيانات الوحدة غير صحيحة، راجع الحقل المذكور',
    'einvoice.otp_invalid': 'رمز التحقق ستة أرقام. خذه من بوابة فاتورة (fatoora.zatca.gov.sa) ثم أدخله',
    'einvoice.unit_locked': 'لا تُعدَّل بيانات الوحدة بعد أن صدرت لها شهادة، لأن الشهادة مبنية عليها',
    'einvoice.no_unit': 'احفظ بيانات الوحدة أولًا',
    'einvoice.step_order': 'أكمل الخطوة التي قبل هذه أولًا، أو أن هذه الخطوة تمّت',
    'einvoice.app_not_ready': 'تطبيق هيئة الزكاة غير جاهز في متجرك، أعد المحاولة بعد لحظات',
    'einvoice.csid_failed': 'رفضت الهيئة الطلب. إن كان رمز التحقق منتهيًا أو خاطئًا فاطلب رمزًا جديدًا من بوابة فاتورة وأعد المحاولة',
    'einvoice.checks_failed': 'لم تنجح فحوص الامتثال. اقرأ رسائل الهيئة أسفل الخطوة وصحّح بيانات الوحدة أو أعد طلب الشهادة',
    'einvoice.activate_failed': 'تعذّر إصدار شهادة الإنتاج. أعد المحاولة، وإن تكرر الرفض فاطلب شهادة جديدة بخطوة الرمز',
    'einvoice.renew_failed': 'رفضت الهيئة تجديد الشهادة. اطلب رمزًا جديدًا من بوابة فاتورة وأعد المحاولة',
    'einvoice.limit_invalid': 'حدّ الصفحة غير صحيح',
    'einvoice.cursor_invalid': 'مؤشر الصفحة غير صحيح',
    'einvoice.unit_not_found': 'لا وحدة فوترة في متجرك',
  },
  en: {
    'einvoice.not_eligible': 'ZATCA e-invoicing is for Saudi stores registered for VAT. Register your store for tax (in Saudi riyals) on the tax screen first',
    'einvoice.details_invalid': 'The unit details are not valid, check the field named',
    'einvoice.otp_invalid': 'The one-time password is six digits. Get it from the Fatoora portal (fatoora.zatca.gov.sa) and enter it',
    'einvoice.unit_locked': 'The unit’s details cannot be changed once a certificate was issued, because the certificate is built on them',
    'einvoice.no_unit': 'Save the unit’s details first',
    'einvoice.step_order': 'Finish the step before this one first, or this step is already done',
    'einvoice.app_not_ready': 'The ZATCA app is not ready in your store, try again in a moment',
    'einvoice.csid_failed': 'ZATCA refused the request. If the one-time password is expired or wrong, get a new one from the Fatoora portal and try again',
    'einvoice.checks_failed': 'The compliance checks did not pass. Read ZATCA’s messages under the step and correct the unit’s details, or ask for the certificate again',
    'einvoice.activate_failed': 'The production certificate could not be issued. Try again, and if it is refused again, ask for a new certificate with the password step',
    'einvoice.renew_failed': 'ZATCA refused to renew the certificate. Get a new one-time password from the Fatoora portal and try again',
    'einvoice.limit_invalid': 'The page size is not valid',
    'einvoice.cursor_invalid': 'The page cursor is not valid',
    'einvoice.unit_not_found': 'Your store has no e-invoicing unit',
  },
};
