// The words the page prints for «ابدأ مع سنونو», «اطلب موقعك» and the page's own
// error reports, in nobel's sentences (`sanono.ts`, `serviceRequests.ts`).
export const THEME_NOT_FOUND = 'الثيم غير موجود.';
export const START_UNAVAILABLE = '«ابدأ مع سنونو» غير متاح الآن — حاول لاحقًا.';
export const START_FAILED = 'تعذّر تجهيز الثيم الآن. لم يُنشأ شيء، حاول مرة أخرى بعد قليل.';
/** A theme started on a store that is live: what it does and does not do, and that the merchant must say yes (spec 11.4.1). */
export const REPLACE_NEEDS_CONFIRM = 'هذا المتجر منشور. البدء من قالب جاهز ينشئ مسودة تستبدل التصميم الحالي ولا يمسّ بياناتك، ولا يتغيّر المتجر المنشور حتى تنشر المسودة. أكّد الاستبدال للمتابعة.';
export const OPERATION_REQUIRED = 'معرّف العمليّة مطلوب؛ حدّث الصفحة وأعد المحاولة.';
export const LOGO_TYPE = 'الشعار يجب أن يكون صورة PNG أو JPG أو WebP.';
export const LOGO_TOO_BIG = 'حجم الشعار أكبر من ١ ميجا.';
export const LOGO_EMPTY = 'الشعار فارغ.';
export const WHATSAPP_INVALID = 'رقم واتساب غير صالح. اكتبه كاملًا بمفتاح الدولة.';
export const WHATSAPP_REQUIRED = 'رقم واتساب مطلوب.';
export const SNOONU_LINK = 'رابط سنونو يجب أن يكون رابطًا صالحًا يبدأ بـ https://';

export const required = (field: string): string => `${field} مطلوب.`;
export const invalid = (field: string): string => `${field} غير صالح.`;
export const unavailable = (field: string): string => `${field} غير متاح.`;
export const tooLong = (field: string, max: number): string => `${field} أطول من ${String(max)} حرفًا.`;

export const SERVICE_KIND_UNKNOWN = 'نوع الخدمة غير معروف.';
export const SERVICE_PHONE = 'اكتب رقم هاتف صحيحًا نصلك عليه، مثل +966 50 000 0000.';
export const SERVICE_NEED = 'اكتب ما تحتاجه بجملة أو جملتين على الأقل.';
export const SERVICE_TOO_MANY = 'أرسلت طلبات كثيرة في ساعة. سنردّ عليك قريبًا، ويمكنك المحاولة بعد قليل.';
export const UPLOAD_KIND = 'نوع الملف غير معروف.';
export const UPLOAD_LOGO_BIG = 'الشعار أكبر من 2 ميغابايت.';
export const UPLOAD_VOICE_BIG = 'الرسالة الصوتية أطول من المسموح.';
export const UPLOAD_LOGO_TYPE = 'الشعار صورة PNG أو JPG أو WebP.';
export const UPLOAD_VOICE_TYPE = 'تعذّر قراءة التسجيل الصوتي.';
export const PAGE_TOO_MANY = 'طلبات كثيرة. حاول بعد قليل.';
