// A home page that holds every section of the base theme's library, filled with sample content: for the tests that look at the
// whole library at once (contrast, overflow). `handles` are products of the shop under test.
const img = (name: string): { src: string; alt: string; width: number; height: number } => ({ src: `/sample-media/${name}.png`, alt: '', width: 800, height: 800 });
const both = (ar: string, en: string): { ar: string; en: string } => ({ ar, en });
type Blocks = Record<string, { type: string; settings: Record<string, unknown> }>;

function blocks(type: string, items: readonly Record<string, unknown>[]): { blocks: Blocks; block_order: string[] } {
  const out: Blocks = {};
  items.forEach((settings, index) => { out[`b${String(index)}`] = { type, settings }; });
  return { blocks: out, block_order: items.map((_, index) => `b${String(index)}`) };
}

export function libraryHome(handles: readonly string[]): string {
  const first = handles[0] ?? 'none';
  const sections: Record<string, unknown> = {
    hero: { type: 'hero', settings: { layout: 'overlay', image: img('rose'), eyebrow: both('جديد', 'New'), heading: both('أناقة هادئة', 'Quiet elegance'), text: both('قطع منتقاة بعناية.', 'Pieces chosen with care.'), button_label: both('تسوّق', 'Shop') } },
    slider: { type: 'hero-slider', settings: {}, ...blocks('slide', [{ image: img('amber'), heading: both('إطلالات المساء', 'Evening looks'), text: both('قطع للمناسبات.', 'Pieces for occasions.'), button_label: both('تسوّق', 'Shop') }, { image: img('musk'), heading: both('عرض الموسم', 'Season offer') }]) },
    cats: { type: 'category-tiles', settings: { heading: both('التصنيفات', 'Categories') } },
    rail: { type: 'featured-collection', settings: { collection: 'perfumes', layout: 'rail', heading: both('الأكثر طلبًا', 'Most wanted') } },
    featured: { type: 'featured-product', settings: { product: first, eyebrow: both('منتج الأسبوع', 'Product of the week') } },
    editorial: { type: 'editorial-split', settings: { image: img('oud'), image_2: img('box'), eyebrow: both('الورشة', 'The atelier'), heading: both('قماش يروي حكاية', 'Cloth with a story'), text: both('نختار كل قماش بأنفسنا.', 'We choose every fabric ourselves.'), button_label: both('اقرأ أكثر', 'Read more') } },
    look: { type: 'lookbook', settings: { image: img('citrus'), heading: both('تسوّق الإطلالة', 'Shop the look') }, ...blocks('spot', handles.slice(0, 3).map((handle, index) => ({ product: handle, x: 25 + index * 25, y: 30 + index * 15 }))) },
    quotes: { type: 'testimonials', settings: { heading: both('آراء العملاء', 'Reviews') }, ...blocks('quote', [{ text: both('جودة ممتازة.', 'Excellent quality.'), name: both('نورة', 'Noura'), role: both('الدوحة', 'Doha'), rating: 5 }, { text: both('توصيل سريع.', 'Fast delivery.'), name: both('مريم', 'Maryam'), rating: 4 }]) },
    story: { type: 'brand-story', settings: { image: img('sandal'), heading: both('قصتنا', 'Our story'), text: both('بدأنا بقطعة واحدة.', 'We began with one piece.') }, ...blocks('stat', [{ number: '+5000', label: both('عميل', 'Customers') }, { number: '12', label: both('سنة', 'Years') }]) },
    logos: { type: 'logo-list', settings: { heading: both('ظهرنا في', 'As seen in') }, ...blocks('logo', [{ name: both('فوغ', 'Vogue') }, { name: both('إيلي', 'Elle') }]) },
    menu: { type: 'menu-list', settings: { heading: both('القائمة', 'Menu') }, ...blocks('item', [{ name: both('إسبريسو', 'Espresso'), price: '12', text: both('جرعة مركزة', 'A concentrated shot') }, { name: both('فلات وايت', 'Flat white'), price: '16' }]) },
    countdown: { type: 'countdown-banner', settings: { heading: both('خصم 30٪', '30% off'), text: both('لفترة قصيرة.', 'For a short time.'), ends: '2099-01-01 00:00', button_label: both('اغتنم', 'Grab it') } },
    map: { type: 'map-hours', settings: { heading: both('ساعات العمل', 'Opening hours') }, ...blocks('hours', [{ days: both('يوميًا', 'Daily'), time: '10:00 – 22:00' }]) },
    single: { type: 'testimonials', settings: { layout: 'single' }, ...blocks('quote', [{ text: both('أجمل تجربة تسوّق.', 'The loveliest shopping.'), name: both('ريم', 'Reem') }]) },
    insta: { type: 'instagram-grid', settings: { heading: both('تابعونا', 'Follow us') }, ...blocks('photo', ['rose', 'amber', 'musk', 'oud'].map((name) => ({ image: img(name) }))) },
    text: { type: 'rich-text', settings: { heading: both('رسالتنا', 'Our promise'), text: both('أزياء تدوم.', 'Fashion that lasts.'), button_label: both('تعرّف علينا', 'Meet us') } },
    news: { type: 'newsletter', settings: { heading: both('انضم إلينا', 'Join us'), text: both('أحدث العروض.', 'The latest offers.') } },
  };
  return JSON.stringify({ sections, order: Object.keys(sections) });
}
