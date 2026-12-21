// The two small pages the merchant page's addresses lead to besides the page itself (audit 19): the guide
// (`/guide`, which the page's «الشروحات» links and its guide band name) and the 404 page. Fixed text, drawn in the
// page's own look (its colours and its Tajawal faces, from the files the page serves); nothing in a request reaches
// either of them but the language, taken from a closed list.
export type SiteLanguage = 'ar' | 'en';

export const SITE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The parts the page's guide band links to (`/guide#ar-<part>`). Each is true of Arabfy as built (spec 12, 13). */
const PARTS: readonly { readonly id: string; readonly ar: readonly [string, string]; readonly en: readonly [string, string] }[] = [
  {
    id: 'start',
    ar: ['كيف تبدأ', 'بعد الدخول تجد ثلاث طرق للبدء: ابدأ من قالب جاهز، أو ابنِ بالذكاء الاصطناعي بوصفٍ تكتبه بكلامك، أو اطلب موقعك فيبنيه فريقنا ويسلّمه لك.'],
    en: ['Getting started', 'After you sign in there are three ways to start: begin from a ready template, build with AI from a description in your own words, or order your site and let our team build and hand it over.'],
  },
  {
    id: 'ai',
    ar: ['البناء بالذكاء الاصطناعي', 'صِف متجرك في الصندوق: ما تبيع، وألوانك، ولغته. يبني المساعد متجرك أمامك خطوةً خطوة، ويمكنك إيقافه في أي لحظة ثم إكمال البناء.'],
    en: ['Building with AI', 'Describe your store in the box: what you sell, your colours, its language. The assistant builds it in front of you step by step, and you can stop it at any moment and carry on later.'],
  },
  {
    id: 'templates',
    ar: ['القوالب', 'اختر ثيمًا جاهزًا من عرض القوالب، واملأ الاسم والألوان والخطوط واللغة ورقم واتساب، فيُنشأ متجرك ويُنشر نسخةً أولى بلا ذكاء اصطناعي.'],
    en: ['Templates', 'Pick a ready theme from the template gallery and fill in the name, colours, fonts, language and WhatsApp number. Your store is created and published as a first version, with no AI involved.'],
  },
  {
    id: 'editor',
    ar: ['محرّر المشروع', 'تعدّل متجرك بالكلام: «كبّر الصور»، «أضف صفحة فروعنا». تشاهد المعاينة أمامك، ويحفظ سجلّ النسخ كل تغيير فتعود إلى أي نسخة سابقة متى شئت دون أن يُمحى شيء.'],
    en: ['The project editor', 'You change your store by talking to it: “enlarge the photos”, “add a branches page”. You watch the preview beside you, and the version history keeps every change so you can go back to any earlier version without losing anything.'],
  },
  {
    id: 'publish',
    ar: ['النشر', 'زر «نشر» تأكيد واحد: يعرض عنوان متجرك ويجعل المسودة الحالية حيّة. أي تعديل بعده يبقى مسودة حتى تنشره.'],
    en: ['Publishing', 'The “Publish” button is a single confirmation: it shows your store’s address and makes the current draft live. Any change after that stays a draft until you publish it.'],
  },
  {
    id: 'balance',
    ar: ['الرصيد', 'لك رصيد ذكاء شهري من باقتك، يظهر في أعلى الصفحة الرئيسية: ما تبقّى منه ومقداره للشهر. يُستهلك مع كل طلب للمساعد، ويتجدّد كل شهر.'],
    en: ['Balance', 'Your plan gives you a monthly AI credit, shown at the top of the home page: what is left of it and its size for the month. Each request to the assistant uses some, and it renews every month.'],
  },
  {
    id: 'services',
    ar: ['الخدمات والدعم', 'احتجت موقعًا مبنيًّا لك؟ استعمل «اطلب موقعك». وللمساعدة اضغط زر «الدعم المباشر» أسفل الصفحة، فيصلك الرد على واتساب.'],
    en: ['Services and support', 'Need a site built for you? Use “Order your site”. For help, press the “Live support” button at the foot of the page and the reply reaches you on WhatsApp.'],
  },
];

const STYLE =
  '@font-face{font-family:Tajawal;font-weight:400;font-display:swap;src:url(/fonts/tajawal-400-arabic.woff2) format("woff2");unicode-range:U+0600-06FF,U+200C-200E,U+FB50-FDFF,U+FE70-FEFC}' +
  '@font-face{font-family:Tajawal;font-weight:400;font-display:swap;src:url(/fonts/tajawal-400-latin.woff2) format("woff2");unicode-range:U+0000-00FF,U+2000-206F}' +
  '@font-face{font-family:Tajawal;font-weight:700;font-display:swap;src:url(/fonts/tajawal-700-arabic.woff2) format("woff2");unicode-range:U+0600-06FF,U+200C-200E,U+FB50-FDFF,U+FE70-FEFC}' +
  '@font-face{font-family:Tajawal;font-weight:700;font-display:swap;src:url(/fonts/tajawal-700-latin.woff2) format("woff2");unicode-range:U+0000-00FF,U+2000-206F}' +
  ':root{--ground:#f7f6f1;--panel:#fbfaf6;--ink:#17362f;--soft:#687772;--rule:rgba(0,0,0,.1);--accent:#d90217}' +
  'body{margin:0;background:var(--ground);color:var(--ink);font-family:Tajawal,system-ui,sans-serif;line-height:1.9}' +
  'main{max-width:44rem;margin:0 auto;padding:2.5rem 1.25rem 4rem}h1{font-size:clamp(1.8rem,1.2rem + 2.4vw,2.6rem);margin:0 0 .5rem;line-height:1.2}' +
  'h2{font-size:1.15rem;margin:0 0 .35rem}p{margin:0 0 1rem;color:var(--soft)}section{padding:1rem 1.1rem;margin:0 0 .8rem;border:1px solid var(--rule);border-radius:14px;background:var(--panel)}' +
  'section p{margin:0}nav{display:flex;gap:1.2rem;margin-bottom:1.5rem;font-weight:700}a{color:var(--accent)}' +
  '.go{display:inline-block;padding:.55rem 1.2rem;border-radius:12px;background:var(--accent);color:#fff;text-decoration:none;font-weight:700}';

const WORDS = {
  ar: { home: 'الرئيسية', other: 'English', otherCode: 'en', guide: 'الشروحات', lead: 'كل ما تحتاجه لتبدأ، خطوة بخطوة.', lost: 'الصفحة غير موجودة', lostBody: 'ربما تغيّر هذا العنوان أو لم يكن موجودًا. ارجع إلى الصفحة الرئيسية وابدأ من هناك.', back: 'العودة إلى سويها' },
  en: { home: 'Home', other: 'العربية', otherCode: 'ar', guide: 'Guide', lead: 'Everything you need to get going, step by step.', lost: 'Page not found', lostBody: 'This address may have changed or never existed. Go back to the home page and start from there.', back: 'Back to Sawiha' },
} as const;

const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function shell(lang: SiteLanguage, title: string, nav: string, body: string): string {
  return `<!doctype html>
<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<nav>${nav}</nav>
${body}
</main>
</body>
</html>
`;
}

export function guidePageHtml(lang: SiteLanguage): string {
  const w = WORDS[lang];
  // `ar-<part>` is the address the page's links carry in both languages, so it is the one every section answers to.
  const sections = PARTS.map((part, at) => {
    const [heading, text] = part[lang];
    return `<section id="ar-${part.id}"><h2 id="en-${part.id}">${at + 1}. ${escape(heading)}</h2><p>${escape(text)}</p></section>`;
  }).join('\n');
  const nav = `<a href="/">${w.home}</a><a href="/guide?lang=${w.otherCode}" hreflang="${w.otherCode}" lang="${w.otherCode}">${w.other}</a>`;
  return shell(lang, w.guide, nav, `<h1>${w.guide}</h1>\n<p>${w.lead}</p>\n${sections}`);
}

export function notFoundPageHtml(lang: SiteLanguage): string {
  const w = WORDS[lang];
  return shell(lang, w.lost, `<a href="/">${w.home}</a>`, `<h1>${w.lost}</h1>\n<p>${w.lostBody}</p>\n<a class="go" href="/">${w.back}</a>`);
}
