// The policies of a store (spec 14): return, privacy, contact. The merchant
// fills them in; until they do, the store has a template made from its profile.
// Pure code: the kinds, the limits, the templates and the page.
import { AppError } from '../../../kernel/errors.ts';

export const STORE_POLICY_KINDS = ['return', 'privacy', 'contact'] as const;
export type StorePolicyKind = (typeof STORE_POLICY_KINDS)[number];

export const STORE_POLICY_BODY_MAX = 20_000;

export type PolicyLanguage = 'ar' | 'en';

export function isStorePolicyKind(value: string): value is StorePolicyKind {
  return (STORE_POLICY_KINDS as readonly string[]).includes(value);
}

/** The stable address on a store host that a theme links to. */
export function storePolicyPath(kind: StorePolicyKind): string {
  return `/policies/${kind}`;
}

/** What the template is made from: the store's profile, as the storefront already shows it. */
export interface PolicyProfile {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly whatsapp: string | null;
  /** `ar` or `en`: the language a visitor with no preference is shown. */
  readonly primaryLocale: PolicyLanguage;
}

export interface PolicyTexts {
  readonly bodyAr: string;
  readonly bodyEn: string;
}

/**
 * A blank left to fill in, such as «[عدد]» or «[number]»: square brackets round words with no digit in them. A text that still
 * has one is not a policy yet, so it is refused when saved and never shown to a shopper.
 */
const PLACEHOLDER = /\[[^\]\n\p{N}]*\p{L}[^\]\n\p{N}]*\]/u;

/** The first blank left in the text, as written, or undefined when there is none. */
export function placeholderIn(text: string): string | undefined {
  return PLACEHOLDER.exec(text)?.[0];
}

export function checkBody(text: string): string {
  if (text.length > STORE_POLICY_BODY_MAX) throw new AppError('invalid', 'policies.body_too_long', { details: { max: STORE_POLICY_BODY_MAX } });
  const blank = placeholderIn(text);
  if (blank !== undefined) throw new AppError('invalid', 'policies.placeholder_left', { details: { placeholder: blank } });
  return text;
}

/** Used in an English sentence when the store has no English name: the Arabic name in the middle of English words reads wrongly. */
const NAME_FALLBACK_EN = 'our store';

function nameOf(profile: PolicyProfile, lang: PolicyLanguage): string {
  const own = (lang === 'ar' ? profile.nameAr : profile.nameEn).trim();
  if (own !== '') return own;
  return lang === 'ar' ? profile.nameEn.trim() : NAME_FALLBACK_EN;
}

const LRI = '\u2066';
const PDI = '\u2069';

/**
 * A phone number or an e-mail inside text of the other direction, as one left-to-right unit: in Arabic text «+966…» would
 * otherwise be drawn «966…+». The isolate is in the text itself, so the theme page, the panel's textarea and a copy all read it right.
 */
export function isolated(value: string): string {
  return `${LRI}${value}${PDI}`;
}

function contactLines(profile: PolicyProfile, lang: PolicyLanguage): string {
  const labels = lang === 'ar' ? { email: 'البريد الإلكتروني', phone: 'الهاتف', whatsapp: 'واتساب' } : { email: 'E-mail', phone: 'Phone', whatsapp: 'WhatsApp' };
  const lines: string[] = [];
  if (profile.email !== null && profile.email !== '') lines.push(`${labels.email}: ${isolated(profile.email)}`);
  if (profile.phone !== null && profile.phone !== '') lines.push(`${labels.phone}: ${isolated(profile.phone)}`);
  if (profile.whatsapp !== null && profile.whatsapp !== '') lines.push(`${labels.whatsapp}: ${isolated(profile.whatsapp)}`);
  return lines.join('\n');
}

const ASK_AR = 'تواصل معنا عبر:';
const ASK_EN = 'Contact us:';

/** The template of one policy in one language; the merchant edits it to match how the store works. */
function templateIn(kind: StorePolicyKind, profile: PolicyProfile, lang: PolicyLanguage): string {
  const name = nameOf(profile, lang);
  const contact = contactLines(profile, lang);
  const reach = contact === '' ? '' : `\n\n${lang === 'ar' ? ASK_AR : ASK_EN}\n${contact}`;
  if (lang === 'ar') {
    if (kind === 'return') {
      return `سياسة الإرجاع والاستبدال في ${name}\n\nيمكنك طلب إرجاع المنتج أو استبداله خلال 7 أيام من استلامه، بشرط أن يكون بحالته الأصلية وغير مستعمل.\n\nلا تُقبل إعادة المنتجات القابلة للتلف أو المصنوعة حسب الطلب.\n\nيُرد المبلغ بعد استلام المنتج وفحصه خلال 7 أيام عمل.${reach}`;
    }
    if (kind === 'privacy') {
      return `سياسة الخصوصية في ${name}\n\nنجمع ما تدخله عند الطلب أو في نماذج المتجر (الاسم، الجوال، العنوان) لنفّذ طلبك ونتواصل معك بشأنه فقط.\n\nلا نبيع بياناتك ولا نشاركها إلا مع من يلزم لتوصيل طلبك.\n\nيمكنك طلب حذف بياناتك في أي وقت.${reach}`;
    }
    return `تواصل مع ${name}\n\nنسعد بأسئلتك واقتراحاتك، ونردّ عادةً خلال يوم عمل واحد.${reach}`;
  }
  if (kind === 'return') {
    return `Returns and exchanges at ${name}\n\nYou may ask to return or exchange a product within 7 days of receiving it, if it is in its original condition and unused.\n\nPerishable items and made-to-order items cannot be returned.\n\nRefunds are made within 7 working days after we receive and check the product.${reach}`;
  }
  if (kind === 'privacy') {
    return `Privacy at ${name}\n\nWe collect what you enter when ordering or in the store's forms (name, phone, address) only to fulfil your order and contact you about it.\n\nWe do not sell your data and share it only with those needed to deliver your order.\n\nYou may ask us to delete your data at any time.${reach}`;
  }
  return `Contact ${name}\n\nWe are glad to hear your questions and suggestions, and usually reply within one working day.${reach}`;
}

export function templateFor(kind: StorePolicyKind, profile: PolicyProfile): PolicyTexts {
  return { bodyAr: templateIn(kind, profile, 'ar'), bodyEn: templateIn(kind, profile, 'en') };
}

const TITLES: Readonly<Record<StorePolicyKind, Readonly<Record<PolicyLanguage, string>>>> = {
  return: { ar: 'سياسة الإرجاع', en: 'Return policy' },
  privacy: { ar: 'سياسة الخصوصية', en: 'Privacy policy' },
  contact: { ar: 'تواصل معنا', en: 'Contact us' },
};

/** What a shopper reads of one policy: its title and its text, in one language. The theme draws it; every word is data, never markup. */
export interface StorePolicyText {
  readonly locale: PolicyLanguage;
  readonly title: string;
  readonly body: string;
}

const fit = (own: string, fallback: string): string => (placeholderIn(own) === undefined ? own : fallback);

/**
 * The text of a policy that is fit for a shopper. A saved text that still has a blank in it («[عدد]», saved before blanks were
 * refused) is not shown: the template, which has none, stands in for that language.
 */
export function shopperTexts(saved: PolicyTexts, template: PolicyTexts): PolicyTexts {
  return { bodyAr: fit(saved.bodyAr, template.bodyAr), bodyEn: fit(saved.bodyEn, template.bodyEn) };
}

/** The language to draw: the one asked for if the policy has text in it, else the other, else none. */
export function languageFor(texts: PolicyTexts, wanted: PolicyLanguage): PolicyLanguage | undefined {
  const has = { ar: texts.bodyAr.trim() !== '', en: texts.bodyEn.trim() !== '' };
  if (has[wanted]) return wanted;
  const other: PolicyLanguage = wanted === 'ar' ? 'en' : 'ar';
  return has[other] ? other : undefined;
}

export function storePolicyText(kind: StorePolicyKind, texts: PolicyTexts, wanted: PolicyLanguage): StorePolicyText | undefined {
  const lang = languageFor(texts, wanted);
  if (lang === undefined) return undefined;
  return { locale: lang, title: TITLES[kind][lang], body: lang === 'ar' ? texts.bodyAr : texts.bodyEn };
}
