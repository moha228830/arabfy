// The policies of a store (spec 14): return, privacy, contact. The merchant
// fills them in; until they do, the store has a template made from its profile.
// Pure code: the kinds, the limits, the templates and the page.
import { AppError } from '../../../kernel/errors.ts';
import { pageHtml, paragraphsOf } from './html.ts';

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

export function checkBody(text: string): string {
  if (text.length > STORE_POLICY_BODY_MAX) throw new AppError('invalid', 'policies.body_too_long', { details: { max: STORE_POLICY_BODY_MAX } });
  return text;
}

function nameOf(profile: PolicyProfile, lang: PolicyLanguage): string {
  const own = lang === 'ar' ? profile.nameAr : profile.nameEn;
  const other = lang === 'ar' ? profile.nameEn : profile.nameAr;
  return (own.trim() === '' ? other : own).trim();
}

function contactLines(profile: PolicyProfile, lang: PolicyLanguage): string {
  const labels = lang === 'ar' ? { email: 'البريد الإلكتروني', phone: 'الهاتف', whatsapp: 'واتساب' } : { email: 'E-mail', phone: 'Phone', whatsapp: 'WhatsApp' };
  const lines: string[] = [];
  if (profile.email !== null && profile.email !== '') lines.push(`${labels.email}: ${profile.email}`);
  if (profile.phone !== null && profile.phone !== '') lines.push(`${labels.phone}: ${profile.phone}`);
  if (profile.whatsapp !== null && profile.whatsapp !== '') lines.push(`${labels.whatsapp}: ${profile.whatsapp}`);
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
      return `سياسة الإرجاع والاستبدال في ${name}\n\nيمكنك طلب إرجاع المنتج أو استبداله خلال [عدد] أيام من استلامه، بشرط أن يكون بحالته الأصلية وغير مستعمل.\n\nلا تُقبل إعادة المنتجات القابلة للتلف أو المصنوعة حسب الطلب.\n\nيُرد المبلغ بعد استلام المنتج وفحصه خلال [عدد] أيام عمل.${reach}`;
    }
    if (kind === 'privacy') {
      return `سياسة الخصوصية في ${name}\n\nنجمع ما تدخله عند الطلب أو في نماذج المتجر (الاسم، الجوال، العنوان) لنفّذ طلبك ونتواصل معك بشأنه فقط.\n\nلا نبيع بياناتك ولا نشاركها إلا مع من يلزم لتوصيل طلبك.\n\nيمكنك طلب حذف بياناتك في أي وقت.${reach}`;
    }
    return `تواصل مع ${name}\n\nنسعد بأسئلتك واقتراحاتك، ونردّ خلال [مدة] في أوقات العمل: [أوقات العمل].${reach}`;
  }
  if (kind === 'return') {
    return `Returns and exchanges at ${name}\n\nYou may ask to return or exchange a product within [number] days of receiving it, if it is in its original condition and unused.\n\nPerishable items and made-to-order items cannot be returned.\n\nRefunds are made within [number] working days after we receive and check the product.${reach}`;
  }
  if (kind === 'privacy') {
    return `Privacy at ${name}\n\nWe collect what you enter when ordering or in the store's forms (name, phone, address) only to fulfil your order and contact you about it.\n\nWe do not sell your data and share it only with those needed to deliver your order.\n\nYou may ask us to delete your data at any time.${reach}`;
  }
  return `Contact ${name}\n\nWe are glad to hear your questions and suggestions, and reply within [time] during working hours: [working hours].${reach}`;
}

export function templateFor(kind: StorePolicyKind, profile: PolicyProfile): PolicyTexts {
  return { bodyAr: templateIn(kind, profile, 'ar'), bodyEn: templateIn(kind, profile, 'en') };
}

const TITLES: Readonly<Record<StorePolicyKind, Readonly<Record<PolicyLanguage, string>>>> = {
  return: { ar: 'سياسة الإرجاع', en: 'Return policy' },
  privacy: { ar: 'سياسة الخصوصية', en: 'Privacy policy' },
  contact: { ar: 'تواصل معنا', en: 'Contact us' },
};

/** A language by its own name, written in itself: the link to the other language of a page, which must not repeat the page's title. */
const LANGUAGE_NAMES: Readonly<Record<PolicyLanguage, string>> = { ar: 'العربية', en: 'English' };

/** The language to draw: the one asked for if the policy has text in it, else the other, else none. */
export function languageFor(texts: PolicyTexts, wanted: PolicyLanguage): PolicyLanguage | undefined {
  const has = { ar: texts.bodyAr.trim() !== '', en: texts.bodyEn.trim() !== '' };
  if (has[wanted]) return wanted;
  const other: PolicyLanguage = wanted === 'ar' ? 'en' : 'ar';
  return has[other] ? other : undefined;
}

/** The page a shopper reads. The merchant's text is escaped; nothing the merchant typed is ever markup. */
export function storePolicyHtml(kind: StorePolicyKind, texts: PolicyTexts, lang: PolicyLanguage, storeName: string): string {
  const other: PolicyLanguage = lang === 'ar' ? 'en' : 'ar';
  const otherHas = (other === 'ar' ? texts.bodyAr : texts.bodyEn).trim() !== '';
  const body = lang === 'ar' ? texts.bodyAr : texts.bodyEn;
  return pageHtml({
    lang,
    title: `${TITLES[kind][lang]} | ${storeName}`,
    heading: `${TITLES[kind][lang]}${storeName === '' ? '' : ` - ${storeName}`}`,
    bodyHtml: paragraphsOf(body),
    homeHref: '/',
    alternate: otherHas ? { lang: other, href: `${storePolicyPath(kind)}?lang=${other}`, label: LANGUAGE_NAMES[other] } : undefined,
  });
}

