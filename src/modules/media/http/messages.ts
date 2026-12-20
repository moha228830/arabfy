// What a person reads for each refusal of the media module (spec 15, 17). The
// codes are stable English for machines; these are the sentences.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const MEDIA_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'media.empty': 'الملف فارغ',
    'media.svg_refused': 'ملفات SVG غير مسموحة لأنها قد تحمل سكربتًا. ارفع الصورة بصيغة PNG أو JPEG أو WebP',
    'media.unsupported_type': 'نوع الملف غير مدعوم. المسموح: JPEG وPNG وWebP وGIF وAVIF للصور، وWOFF2 للخطوط',
    'media.type_mismatch': 'امتداد الملف أو نوعه المعلن لا يطابق محتواه الفعلي',
    'media.too_large': 'الملف أكبر من المسموح: الصورة حتى 2 ميغابايت والخط حتى 512 كيلوبايت',
    'media.unreadable': 'تعذّرت قراءة الصورة، قد يكون الملف تالفًا أو ناقصًا',
    'media.animated_refused': 'الصور المتحركة غير مسموحة. ارفع صورة ثابتة',
    'media.busy': 'الخادم مشغول بتصغير الصور الآن، حاول بعد قليل',
    'media.too_many_pixels': 'أبعاد الصورة أكبر من المسموح: حتى 4096 بكسل في أي جهة وحتى 16 مليون بكسل',
    'media.filename_invalid': 'اسم الملف مطلوب في الترويسة X-Filename بترميز URL، في 255 حرفًا أو أقل وبلا رموز تحكم',
    'media.cursor_invalid': 'مؤشر الصفحة غير صالح',
    'media.not_found': 'الملف غير موجود',
    'media.storage_unavailable': 'تعذّر حفظ الملف الآن، حاول بعد قليل',
  },
  en: {
    'media.empty': 'The file is empty',
    'media.svg_refused': 'SVG files are not accepted because they can carry a script. Upload the picture as PNG, JPEG or WebP',
    'media.unsupported_type': 'That file type is not supported. Allowed: JPEG, PNG, WebP, GIF and AVIF pictures, and WOFF2 fonts',
    'media.type_mismatch': 'The file extension or declared type does not match what the file really is',
    'media.too_large': 'The file is too large: pictures up to 2 MB, fonts up to 512 KB',
    'media.unreadable': 'The picture could not be read; the file may be damaged or cut short',
    'media.animated_refused': 'Animated pictures are not accepted. Upload a still picture',
    'media.busy': 'The server is busy resizing pictures right now, try again shortly',
    'media.too_many_pixels': 'The picture is too large: at most 4096 pixels on a side and 16 million pixels in all',
    'media.filename_invalid': 'The file name is required in the X-Filename header, URL-encoded, up to 255 characters and without control characters',
    'media.cursor_invalid': 'The page cursor is not valid',
    'media.not_found': 'The file does not exist',
    'media.storage_unavailable': 'The file could not be saved right now, try again shortly',
  },
};
