// Messages for the people reading an error (spec 15): the code is stable English
// for machines; the message is looked up from it in the caller's language, ar or
// en, and is never written where the error is thrown. A code with no entry falls
// back to its kind (`error.<kind>`), then to the code itself.
import type { ErrorKind } from '../errors.ts';

export type Language = 'ar' | 'en';
export const DEFAULT_LANGUAGE: Language = 'ar';

export interface MessageCatalog {
  lookup(code: string, language: Language): string | undefined;
}

export type Dictionary = Readonly<Record<string, string>>;

export function createMessageCatalog(dictionaries: Readonly<Record<Language, Dictionary>>): MessageCatalog {
  return {
    lookup(code, language) {
      const dictionary = dictionaries[language];
      return Object.hasOwn(dictionary, code) ? dictionary[code] : undefined;
    },
  };
}

/** The language of the first listed tag we have, by quality; Arabic when none is. */
export function pickLanguage(acceptLanguage: string | undefined): Language {
  if (acceptLanguage === undefined) return DEFAULT_LANGUAGE;
  const ranked = acceptLanguage
    .split(',')
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((p) => /^\s*q=([0-9.]+)\s*$/u.exec(p)?.[1]).find((v) => v !== undefined);
      const quality = q === undefined ? 1 : Number(q);
      return { tag: tag.trim().toLowerCase(), quality: Number.isNaN(quality) ? 0 : quality, index };
    })
    .filter((t) => t.quality > 0)
    .toSorted((a, b) => b.quality - a.quality || a.index - b.index);
  for (const { tag } of ranked) {
    const primary = tag.split('-')[0];
    if (primary === 'ar') return 'ar';
    if (primary === 'en') return 'en';
  }
  return DEFAULT_LANGUAGE;
}

export function messageFor(catalog: MessageCatalog, kind: ErrorKind, code: string, language: Language): string {
  return catalog.lookup(code, language) ?? catalog.lookup(`error.${kind}`, language) ?? code;
}

/** The codes the kernel's http edge raises, in both languages. Modules add their own dictionaries. */
export const KERNEL_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'auth.required': 'سجّل الدخول أولًا',
    'auth.invalid': 'انتهت الجلسة، سجّل الدخول من جديد',
    'auth.admin_only': 'هذا الإجراء لمدير المنصة فقط',
    'store.not_found': 'المتجر غير موجود',
    'actor.scope_missing': 'ليس لديك صلاحية لهذا الإجراء',
    'actor.ai_not_allowed': 'هذا الإجراء ليس من عمل الذكاء الاصطناعي',
    'actor.not_own_draft': 'يعدّل الذكاء الاصطناعي المسودات التي أنشأها بنفسه فقط',
    'route.not_found': 'الصفحة المطلوبة غير موجودة',
    'request.invalid': 'البيانات المرسلة غير صالحة',
    'request.too_large': 'حجم الطلب أكبر من المسموح',
    'request.unsupported_media_type': 'نوع المحتوى المرسل غير مدعوم',
    'csrf.token': 'رمز الحماية غير صحيح، أعد تحميل الصفحة',
    'csrf.origin': 'مصدر الطلب غير مسموح',
    'idempotency.key_invalid': 'مفتاح منع التكرار (Idempotency-Key) غير صالح',
    'idempotency.key_reused': 'استُعمل مفتاح منع التكرار نفسه لطلب مختلف',
    'idempotency.in_progress': 'الطلب نفسه قيد التنفيذ، أعد المحاولة بعد قليل',
    internal_error: 'حدث خطأ غير متوقع، حاول لاحقًا',
    'error.invalid': 'البيانات المرسلة غير صالحة',
    'error.unprocessable': 'تعذّر تنفيذ الطلب كما أُرسل',
    'error.unauthenticated': 'سجّل الدخول أولًا',
    'error.forbidden': 'ليس لديك صلاحية لهذا الإجراء',
    'error.not_found': 'غير موجود',
    'error.conflict': 'تغيّرت الحالة، أعد المحاولة',
    'error.limit': 'تجاوزت الحد المسموح، حاول لاحقًا',
    'error.unavailable': 'الخدمة غير متاحة الآن، حاول بعد قليل',
    'error.internal': 'حدث خطأ غير متوقع، حاول لاحقًا',
  },
  en: {
    'auth.required': 'Sign in first',
    'auth.invalid': 'Your session has ended, sign in again',
    'auth.admin_only': 'This action is for platform admins only',
    'store.not_found': 'Store not found',
    'actor.scope_missing': 'You do not have permission for this action',
    'actor.ai_not_allowed': 'The AI is not allowed to do this',
    'actor.not_own_draft': 'The AI changes only the drafts it made itself',
    'route.not_found': 'The page you asked for does not exist',
    'request.invalid': 'The data sent is not valid',
    'request.too_large': 'The request is larger than allowed',
    'request.unsupported_media_type': 'The content type sent is not supported',
    'csrf.token': 'The protection token is wrong, reload the page',
    'csrf.origin': 'The origin of the request is not allowed',
    'idempotency.key_invalid': 'The Idempotency-Key is not valid',
    'idempotency.key_reused': 'The same Idempotency-Key was used for a different request',
    'idempotency.in_progress': 'The same request is still running, try again in a moment',
    internal_error: 'Something went wrong, try again later',
    'error.invalid': 'The data sent is not valid',
    'error.unprocessable': 'The request cannot be applied as sent',
    'error.unauthenticated': 'Sign in first',
    'error.forbidden': 'You do not have permission for this action',
    'error.not_found': 'Not found',
    'error.conflict': 'The state changed, try again',
    'error.limit': 'You reached a limit, try again later',
    'error.unavailable': 'The service is unavailable right now, try again shortly',
    'error.internal': 'Something went wrong, try again later',
  },
};
