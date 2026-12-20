// The words of the store policies screen (spec 14): the three texts a shopper can read on the storefront.
import type { Sentence } from './common.ts';

export const POLICIES = {
  'nav.policies': { ar: 'سياسات المتجر', en: 'Store policies' },
  'policies.title': { ar: 'سياسات المتجر', en: 'Store policies' },
  'policies.hint': { ar: 'نصوص يقرؤها زبائنك في متجرك. إن لم تكتب نصًّا فيظهر نص جاهز مبنيّ على بيانات متجرك.', en: 'Texts your shoppers read on your store. Until you write one, a ready text made from your store details is shown.' },
  'policies.kind.return': { ar: 'سياسة الإرجاع', en: 'Return policy' },
  'policies.kind.privacy': { ar: 'سياسة الخصوصية', en: 'Privacy policy' },
  'policies.kind.contact': { ar: 'تواصل معنا', en: 'Contact' },
  'policies.ar': { ar: 'النص بالعربية', en: 'Arabic text' },
  'policies.en': { ar: 'النص بالإنجليزية', en: 'English text' },
  'policies.template': { ar: 'هذا نص جاهز من المنصة. احفظه لتجعله نصّك.', en: 'This is the platform’s ready text. Save it to make it yours.' },
  'policies.custom': { ar: 'نصّك المحفوظ', en: 'Your saved text' },
  'policies.save': { ar: 'احفظ', en: 'Save' },
  'policies.saved': { ar: 'حُفظت السياسة', en: 'The policy was saved' },
  'policies.view': { ar: 'اعرضها في المتجر', en: 'View it on the store' },
  'policies.notLive': { ar: 'تظهر الصفحة للزبائن حين يُعتمد المتجر ويُنشر.', en: 'The page is shown to shoppers once the store is approved and live.' },
} as const satisfies Readonly<Record<string, Sentence>>;

