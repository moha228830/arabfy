// The ready themes the platform ships (spec 12.1, decision 8 of 22): the base
// theme and two more, each a folder under `themes/<id>/` that passes the whole
// gate. The list is code, not a file inside the theme, because a theme folder
// may hold only what the contract allows (spec 11.1).
import type { StarterSummary } from './starters.ts';

export const STARTER_THEMES: readonly StarterSummary[] = [
  {
    id: 'base',
    previewPath: '/example-previews/base/1/shot-ar.webp',
    name: { ar: 'الأساسي', en: 'Base' },
    description: { ar: 'ثيم نظيف لأي متجر: رأس وسلة وبحث وصفحات، يناسب كل نشاط.', en: 'A clean theme for any shop: header, cart, search and pages.' },
    category: 'general',
    priceUnits: 0,
  },
  {
    id: 'restaurant',
    previewPath: '/example-previews/restaurant/1/shot-ar.webp',
    name: { ar: 'مطعم', en: 'Restaurant' },
    description: { ar: 'ألوان دافئة وقائمة طعام وساعات عمل بارزة، للمطاعم والمقاهي وطلبات التوصيل.', en: 'Warm colours, a menu look and visible opening hours, for restaurants, cafes and delivery.' },
    category: 'restaurant',
    priceUnits: 0,
  },
  {
    id: 'boutique',
    previewPath: '/example-previews/boutique/1/shot-ar.webp',
    name: { ar: 'بوتيك', en: 'Boutique' },
    description: { ar: 'تصميم هادئ بزوايا حادة وصور طويلة، للأزياء والإكسسوارات.', en: 'A quiet, square-cornered design with tall pictures, for fashion and accessories.' },
    category: 'fashion',
    priceUnits: 0,
  },
];
