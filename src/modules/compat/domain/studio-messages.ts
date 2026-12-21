// The words of the editor's routes, in nobel's voice (second person, naming the next action).
// Marked NEW where nobel has no sentence for the case; the page prints `error` and its status
// lines verbatim. Like the rest of the compat module's words, written here and nowhere else.

export const QUESTION_HEADER = 'سؤال';

/** The tool sentences the progress rows show; an unknown tool is told in general words, never by its identifier. */
const TOOL_SENTENCES: Readonly<Record<string, string>> = {
  read_store: 'يقرأ بيانات المتجر',
  check_theme: 'يفحص التصميم',
  generate_images: 'يولّد الصور',
  upsert_products: 'يضيف المنتجات',
  upsert_collections: 'يرتّب التصنيفات',
  read_upload: 'يقرأ ملفّك المرفق',
};

export const usingTool = (tool: string): string => TOOL_SENTENCES[tool] ?? 'يعمل على متجرك';
export const writingFile = (file: string): string => `يكتب ${file}`;

export const VERDICT_BUILDING = 'يُبنى المتجر…';
export const VERDICT_EDITING = 'يُنفَّذ التعديل…';
export const VERDICT_WAITING = 'ينتظر جوابك';
export const VERDICT_UNBUILT = 'لم يُبنَ بعد';
export const VERDICT_READY = 'جاهز';
export const buildFailed = (detail: string): string => `لم يُبنَ بعد — تعذّر: ${detail}`;
export const editFailed = (detail: string): string => `مبنيّ — تعذّر آخر طلب: ${detail}`;

export const JOB_TIMED_OUT = 'انتهت مهلة البناء قبل أن يكتمل. جرّب مرة أخرى.';
export const JOB_STOPPED = 'أوقفتَ البناء.';
export const PREVIEW_READY = 'جاهزة';
export const PREVIEW_NONE = 'تظهر بعد أول بناء';

/** NEW. */
export const STUDIO_OFF = 'البناء بالذكاء الاصطناعي غير مفعّل الآن.';
export const PROMPT_EMPTY = 'اكتب ما تريده في الصندوق أولًا.';
export const PROMPT_TOO_LONG = 'الطلب طويل جدًّا — اختصره أو قسّمه على طلبين.';
export const JOB_ACTIVE = 'هناك بناء جارٍ لهذا المتجر الآن. انتظر حتى ينتهي أو أوقفه ثم أرسل طلبك.';
export const BUDGET_SPENT = 'انتهى رصيدك هذا الشهر.';
/** Said to the AI for «أكمِل البناء»: the page sends no words with it, so the platform writes them (the stopped request follows). */
export const RESUME_REQUEST = 'أكمِل بناء المتجر من حيث توقّفت، وأنهِ ما بدأته. كان الطلب الذي أوقفه صاحب المتجر:';
export const RESUME_NOTHING = 'لا بناء موقوفًا لأكمله. اكتب ما تريده في الصندوق.';
export const STOPPED_NOTHING = 'لا يوجد بناء جارٍ لإيقافه.';
export const STOPPED_DONE = 'أُوقف البناء.';
export const ATTACHMENT_NAME = 'لم نفهم اسم الملف.';
export const ATTACHMENT_EMPTY = 'الملف فارغ.';
export const ATTACHMENT_TOO_LARGE = 'الملف أكبر من الحد المسموح (6 ميغابايت).';
export const ATTACHMENT_TYPE = 'نوع الملف غير مدعوم، أو أنه ليس ما يقوله اسمه. أرفق PDF أو Word أو Excel أو CSV أو نصًّا أو صورة.';
export const ATTACHMENT_TOO_MANY = 'وصلتَ إلى أقصى عدد من الملفات المرفقة لطلب واحد.';
export const ATTACHMENT_GONE = 'لا ملف بهذا الرقم بين مرفقاتك.';
export const VERSION_MISSING = 'اختر النسخة التي تريد الرجوع إليها.';
export const VERSION_NOT_FOUND = 'لا نسخة بهذا الرقم لهذا المتجر.';
export const VERSION_NOT_PUBLISHABLE = 'هذه النسخة لا تصلح للنشر الآن.';
export const PUBLISH_NOTHING = 'لا شيء لتنشره بعد — اطلب من الذكاء بناء متجرك أولًا.';
export const PUBLISH_RECHECK = 'لم تجتز هذه النسخة فحص النشر على بيانات متجرك الحالية. عدّلها ثم انشر.';
export const PUBLISH_CONFLICT = 'نشرٌ آخر جارٍ لهذا المتجر. أعد المحاولة بعد لحظة.';
export const TIER_UNKNOWN = 'هذا المستوى غير متاح.';
export const STREAM_TICKET_MISSING = 'انتهت الجلسة';
