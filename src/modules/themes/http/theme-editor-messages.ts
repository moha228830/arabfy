// What a person reads for each refusal of the theme editor (spec 13.4, 11.4.1, 17).
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const THEME_EDITOR_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'theme_editor.no_theme': 'لا يوجد تصميم لهذا المتجر بعد. أنشئ متجرك أولًا ثم عدّل شكله',
    'theme_editor.edit_invalid': 'في التعديل ما لا يقبله هذا التصميم. راجع الحقول المعلَّمة وصحّحها',
    'theme_editor.unavailable': 'حفظ التعديلات غير متاح الآن. يمكنك المعاينة فقط، وحاول لاحقًا',
    'theme_editor.version_not_found': 'هذه النسخة غير موجودة في متجرك',
    'theme_editor.preset_not_found': 'هذا النمط غير موجود',
    'theme_editor.image_empty': 'الملف فارغ',
    'theme_editor.image_too_large': 'حجم الصورة أكبر من 2 ميغابايت. صغّرها ثم ارفعها',
    'theme_editor.image_type': 'نوع الملف غير مقبول. ارفع صورة بصيغة بي إن جي أو جي بي جي أو ويب بي',
    'theme_editor.image_dimensions': 'أبعاد الصورة كبيرة جدًا. صغّرها ثم ارفعها',
    'theme.draft_moved': 'تغيّرت المسودة منذ فتحت الصفحة. حدّث الصفحة لترى آخر نسخة، ولم يُكتب شيء فوق عمل أحد',
    'theme.editor_locked': 'يجري بناء الآن في هذا المتجر. المحرّر للقراءة فقط حتى ينتهي',
    'theme.nothing_to_publish': 'لا توجد مسودة لنشرها',
    'theme.recheck_failed': 'لم تجتز المسودة فحص النشر على بيانات متجرك الحالية. راجع ما ذُكر ثم احفظ من جديد',
  },
  en: {
    'theme_editor.no_theme': 'This store has no design yet. Create your store first, then change how it looks',
    'theme_editor.edit_invalid': 'The edit has something this design does not accept. Check the marked fields and correct them',
    'theme_editor.unavailable': 'Saving changes is not available right now. You can still preview; try again later',
    'theme_editor.version_not_found': 'That version is not in your store',
    'theme_editor.preset_not_found': 'That preset does not exist',
    'theme_editor.image_empty': 'The file is empty',
    'theme_editor.image_too_large': 'The picture is larger than 2 MB. Make it smaller and upload it again',
    'theme_editor.image_type': 'That file type is not accepted. Upload a PNG, JPG or WebP picture',
    'theme_editor.image_dimensions': 'The picture is too large in size. Make it smaller and upload it again',
    'theme.draft_moved': 'The draft changed since you opened this page. Reload to see the latest version; nothing was overwritten',
    'theme.editor_locked': 'A build is running in this store. The editor is read-only until it finishes',
    'theme.nothing_to_publish': 'There is no draft to publish',
    'theme.recheck_failed': "The draft did not pass the publish check on your store's current data. Review what is listed, then save again",
  },
};
