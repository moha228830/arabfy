// The words the merchant page shows from the server's answers, kept exactly as
// nobel's gateway writes them (the page prints `error` verbatim, and its English
// catalogue translates these very sentences). A sentence nobel has no word for
// is marked NEW: it is written in nobel's voice (second person, naming the next
// action) and has no English entry in the page's catalogue yet.

/** Wrong password, or an address with no account: one sentence for both. */
export const CREDENTIAL_REFUSAL = 'البريد أو كلمة المرور غير صحيحة';
/** NEW. The password was right and the account asks for its second step (spec 18.13). */
export const MFA_ASK = 'اكتب رمز التحقق من تطبيق المصادقة، أو أحد رموز الاسترجاع.';
/** NEW. */
export const MFA_WRONG = 'رمز التحقق غير صحيح أو استُعمل من قبل';
/** Wrong or spent recovery code. */
export const RECOVERY_REFUSAL = 'البريد أو رمز الاستعادة غير صحيح';

export const EMAIL_MISSING = 'اكتب بريدك الإلكتروني في الخانة الأولى.';
export const PASSWORD_MISSING = 'اكتب كلمة المرور في الخانة الثانية.';
export const RECOVERY_CODE_MISSING = 'اكتب أحد رموز الاستعادة التي حفظتها عند إنشاء حسابك.';
export const NEW_PASSWORD_MISSING = 'اكتب كلمة المرور الجديدة في الخانة الأخيرة.';
export const CURRENT_PASSWORD_MISSING = 'اكتب كلمة مرورك الحاليّة لتأكيد هويّتك.';
export const EMAIL_INVALID = 'البريد غير صالح';
export const ACCOUNT_GONE = 'حسابٌ لم يعد موجودًا';

/** The characters of one recovery code, dashes not counted (three groups of four). */
export const RECOVERY_CODE_CHARACTERS = 12;

export function recoveryCodeMalformed(): string {
  return `رمز الاستعادة ${String(RECOVERY_CODE_CHARACTERS)} محرفًا — انسخه كما هو مكتوب في ورقتك.`;
}

export function passwordTooShort(minimum: number): string {
  return `كلمة المرور قصيرة — ${String(minimum)} محارف على الأقل. جملة قصيرة تتذكّرها أفضل من كلمة معقّدة تنساها.`;
}

export function passwordTooLong(maximum: number): string {
  return `كلمة المرور طويلة — ${String(maximum)} محرفًا كحدّ أقصى.`;
}

/** NEW. */
export const PASSWORD_TOO_COMMON = 'كلمة المرور شائعة جدًّا — اختر جملة لا يخمّنها أحد.';
/** NEW. */
export const PASSWORD_IS_EMAIL = 'كلمة المرور لا تكون هي بريدك — اختر غيرها.';

export function tooManyAttempts(minutes: number): string {
  return `محاولات دخول كثيرة لهذا البريد. انتظر ${String(minutes)} دقيقة ثمّ أعد المحاولة.`;
}

// Email confirmation (nobel's confirmations.ts).
export const CONFIRMATION_REOPEN = 'أعد فتح طلب التأكيد ثم حاول مرة أخرى';
export const CONFIRMATION_CODE_WRONG = 'الرمز غير صحيح';
export const CONFIRMATION_TOO_MANY = 'طلبتَ رموزًا كثيرة — انتظر قليلًا ثمّ أعد المحاولة';
export const CONFIRMATION_SEND_FAILED = 'تعذّر إرسال الرمز الآن — أعد المحاولة بعد قليل';
/** NEW. */
export const CONFIRMATION_ALREADY = 'بريدك مؤكَّد من قبل';

// Projects (nobel's gateway.ts and slug.ts).
export const PROJECT_NOT_FOUND = 'لا مشروع بهذا المعرّف';
export const NAME_EMPTY = 'الاسم فارغ';
export const NAME_TOO_LONG = 'الاسم طويل';
export const SLUG_MISSING = 'اكتب اسمًا للعنوان';
export const SLUG_TAKEN = 'هذا الاسم محجوز — اختر غيره';
export const SLUG_CHARSET = 'حروف إنجليزيّة صغيرة وأرقام وشرطة فقط';
export const SLUG_HYPHEN_EDGE = 'لا يبدأ الاسم بشرطة ولا ينتهي بها';
export const SLUG_HYPHEN_POSITION = 'هذا الشكل محجوز تقنيًّا — غيّر موضع الشرطتين';

export function slugTooShort(minimum: number): string {
  return `الاسم قصير — ${String(minimum)} أحرف على الأقلّ`;
}

export function slugTooLong(maximum: number): string {
  return `الاسم طويل — ${String(maximum)} حرفًا على الأكثر`;
}

/** NEW: a member who is not the owner asks for an owner's action. */
export const OWNER_ONLY = 'هذا الإجراء لصاحب المشروع وحده';
/** NEW. */
export const STATE_CHANGED = 'تغيّرت حالة المشروع — أعد المحاولة';
