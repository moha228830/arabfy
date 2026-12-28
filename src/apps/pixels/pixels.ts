// The four pixel apps (spec 18.16): the merchant gives an ID and nothing else, with a strict shape, so no script of the
// merchant's can reach a page. The hosts are the ones the providers document for their browser tags; Google's country
// domains of Egypt and Saudi Arabia are listed one by one because a policy cannot say `google.*`.
import type { AppManifest } from '../../modules/apps/index.ts';
import type { PolicyHosts, TrackingApp } from '../types.ts';

export const META_GRAPH_HOST = 'graph.facebook.com';

type Field = AppManifest['fields'][number];

function manifest(id: string, name: { ar: string; en: string }, description: { ar: string; en: string }, fields: readonly Field[], hosts: readonly string[]): AppManifest {
  return { id, kind: 'tracking', name, description, fields, events: [], plans: ['starter', 'growth', 'scale'], countries: ['EG', 'SA'], currencies: ['EGP', 'SAR'], hosts };
}

const idField = (key: string, label: { ar: string; en: string }, pattern: string, maxLength: number, help: { ar: string; en: string }): Field => ({ key, label, secret: false, required: true, maxLength, pattern, help });

export const metaPixel: TrackingApp = {
  manifest: manifest(
    'meta_pixel',
    { ar: 'بكسل ميتا', en: 'Meta Pixel' },
    { ar: 'قِس إعلانات فيسبوك وإنستغرام: مشاهدة المنتج والإضافة للسلة وبدء الدفع والشراء. رمز الوصول يرسل الشراء من الخادم أيضًا (Conversions API).', en: 'Measure your Facebook and Instagram ads: product views, add to cart, checkout and purchase. With an access token the purchase is also sent from the server (Conversions API).' },
    [
      idField('pixel_id', { ar: 'معرّف البكسل', en: 'Pixel ID' }, '^[0-9]{10,20}$', 20, { ar: 'من «مدير الأحداث» في ميتا: أرقام فقط', en: 'In Meta Events Manager: digits only' }),
      { key: 'access_token', label: { ar: 'رمز الوصول (اختياري)', en: 'Access token (optional)' }, secret: true, required: false, maxLength: 500, pattern: '^[A-Za-z0-9_\\-]{20,500}$', help: { ar: 'من «مدير الأحداث»، إعدادات واجهة التحويلات', en: 'In Events Manager, Conversions API settings' } },
    ],
    [META_GRAPH_HOST],
  ),
  loader: 'meta',
  idField: 'pixel_id',
  csp: () => ({ script: ['https://connect.facebook.net'], connect: ['https://www.facebook.com', 'https://connect.facebook.net'], img: ['https://www.facebook.com'], frame: [] }),
};

export const tiktokPixel: TrackingApp = {
  manifest: manifest(
    'tiktok_pixel',
    { ar: 'بكسل تيك توك', en: 'TikTok Pixel' },
    { ar: 'قِس إعلانات تيك توك: مشاهدة المنتج والإضافة للسلة وبدء الدفع والشراء.', en: 'Measure your TikTok ads: product views, add to cart, checkout and purchase.' },
    [idField('pixel_code', { ar: 'رمز البكسل', en: 'Pixel code' }, '^[A-Z0-9]{15,30}$', 30, { ar: 'من «مدير الأحداث» في تيك توك: حروف كبيرة وأرقام', en: 'In TikTok Events Manager: capital letters and digits' })],
    ['analytics.tiktok.com'],
  ),
  loader: 'tiktok',
  idField: 'pixel_code',
  csp: () => ({ script: ['https://analytics.tiktok.com'], connect: ['https://analytics.tiktok.com'], img: ['https://analytics.tiktok.com'], frame: [] }),
};

export const snapPixel: TrackingApp = {
  manifest: manifest(
    'snap_pixel',
    { ar: 'بكسل سناب', en: 'Snap Pixel' },
    { ar: 'قِس إعلانات سناب شات: مشاهدة المنتج والإضافة للسلة وبدء الدفع والشراء.', en: 'Measure your Snapchat ads: product views, add to cart, checkout and purchase.' },
    [idField('pixel_id', { ar: 'معرّف البكسل', en: 'Pixel ID' }, '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', 36, { ar: 'من «مدير الأحداث» في سناب: يشبه 1a2b3c4d-....', en: 'In Snap Events Manager: it looks like 1a2b3c4d-....' })],
    ['tr.snapchat.com'],
  ),
  loader: 'snap',
  idField: 'pixel_id',
  csp: () => ({ script: ['https://sc-static.net'], connect: ['https://tr.snapchat.com'], img: ['https://tr.snapchat.com'], frame: [] }),
};

const GOOGLE_TAG = 'https://www.googletagmanager.com';
const GOOGLE_COUNTRY = ['https://www.google.com', 'https://www.google.com.eg', 'https://www.google.com.sa'];

function googleCsp(id: string): PolicyHosts {
  if (id.startsWith('AW-')) {
    const sites = [GOOGLE_TAG, 'https://www.googleadservices.com', 'https://googleads.g.doubleclick.net', 'https://pagead2.googlesyndication.com', ...GOOGLE_COUNTRY];
    return { script: [GOOGLE_TAG, 'https://www.googleadservices.com', 'https://www.google.com'], img: sites, connect: [...sites, 'https://ad.doubleclick.net'], frame: [GOOGLE_TAG] };
  }
  const sites = [GOOGLE_TAG, 'https://*.google-analytics.com', 'https://*.google.com', 'https://*.g.doubleclick.net', ...GOOGLE_COUNTRY];
  return { script: [GOOGLE_TAG], img: sites, connect: [...sites, 'https://pagead2.googlesyndication.com'], frame: [GOOGLE_TAG] };
}

export const googleTag: TrackingApp = {
  manifest: manifest(
    'google_tag',
    { ar: 'وسم قوقل', en: 'Google tag' },
    { ar: 'إحصاءات قوقل (GA4) أو إعلانات قوقل: أدخل معرّف القياس أو معرّف الإعلانات.', en: 'Google Analytics (GA4) or Google Ads: enter the measurement ID or the Ads ID.' },
    [idField('tag_id', { ar: 'معرّف الوسم', en: 'Tag ID' }, '^(G-[A-Z0-9]{6,12}|AW-[0-9]{8,12})$', 20, { ar: 'يبدأ بـ G- أو AW-', en: 'Starts with G- or AW-' })],
    ['www.googletagmanager.com'],
  ),
  loader: 'google',
  idField: 'tag_id',
  csp: googleCsp,
};
