// Seed products of the sample store (spec §11.5 "بيانات الفحص"): a perfume and
// gift shop in Qatari riyals. Prices are minor units (12500 = 125.00 QAR). The
// draft and archived rows are there on purpose: the store must never serve them.

/** Arabic first, English second. */
export type Bilingual = readonly [ar: string, en: string];

export type ImageKey = 'amber' | 'rose' | 'musk' | 'ocean' | 'sandal' | 'citrus' | 'oud' | 'gift' | 'box';
export type ProductStatus = 'active' | 'draft' | 'archived';

export interface ProductSeed {
  readonly handle: string;
  readonly status: ProductStatus;
  readonly title: Bilingual;
  readonly description: Bilingual;
  /** Price of the base variant, minor units. */
  readonly price: number;
  readonly image: ImageKey;
  /** `sized` sells 30, 50 and 100 ml; `single` has one default variant. */
  readonly kind: 'sized' | 'single';
  /** Every variant carries a compare-at price 25% above its price. */
  readonly sale: boolean;
  /** `last`: the largest size is sold out. `all`: the product is sold out. */
  readonly out: 'none' | 'last' | 'all';
}

type Extras = Partial<Pick<ProductSeed, 'status' | 'sale' | 'out'>>;

function seed(
  handle: string,
  title: Bilingual,
  description: Bilingual,
  price: number,
  image: ImageKey,
  kind: ProductSeed['kind'],
  extras: Extras = {},
): ProductSeed {
  return { handle, title, description, price, image, kind, status: 'active', sale: false, out: 'none', ...extras };
}

export const PRODUCT_SEEDS: readonly ProductSeed[] = [
  // Perfumes
  seed('amber-gold', ['عنبر ذهبي', 'Golden Amber'], ['عطر دافئ بقلب من العنبر والفانيلا، يدوم طوال اليوم.', 'A warm amber and vanilla fragrance that lasts all day.'], 18500, 'amber', 'sized'),
  seed('white-jasmine', ['ياسمين أبيض', 'White Jasmine'], ['ياسمين طازج مع لمسة من المسك الأبيض.', 'Fresh jasmine with a touch of white musk.'], 16000, 'rose', 'sized', { sale: true }),
  seed('orange-blossom', ['زهرة البرتقال', 'Orange Blossom'], ['عبق الحمضيات في ربيع الدوحة، خفيف ومنعش.', 'Citrus blossom in a light, fresh spring scent.'], 14500, 'citrus', 'sized'),
  seed('taif-rose', ['ورد طائفي', 'Taif Rose'], ['ورد الطائف الأصيل بنفحة من العود الهادئ.', 'Authentic Taif rose with a soft breath of oud.'], 21000, 'rose', 'sized', { out: 'last' }),
  seed('night-musk', ['مسك الليل', 'Night Musk'], ['مسك ناعم وخشب داكن لأمسيات هادئة.', 'Soft musk and dark woods for quiet evenings.'], 17500, 'musk', 'sized', { sale: true, out: 'last' }),
  seed('morning-dew', ['عبير الندى', 'Morning Dew'], ['نفحات خضراء ونقية كندى الصباح.', 'Clean green notes, like dew at sunrise.'], 13500, 'ocean', 'sized'),
  seed('sea-breeze', ['نسمة البحر', 'Sea Breeze'], ['ملحي ومنعش، مستوحى من كورنيش الدوحة.', 'Salty and fresh, inspired by the Doha corniche.'], 15500, 'ocean', 'sized'),
  seed('sandalwood', ['خشب الصندل', 'Sandalwood'], ['صندل كريمي مع لمسة من التوابل الدافئة.', 'Creamy sandalwood with warm spices.'], 19500, 'sandal', 'sized'),
  seed('saffron-vanilla', ['فانيلا وزعفران', 'Saffron Vanilla'], ['زعفران فاخر ممزوج بفانيلا ناعمة.', 'Rich saffron blended with smooth vanilla.'], 22500, 'amber', 'sized', { out: 'all' }),
  seed('citrus-mint', ['ليمون ونعناع', 'Citrus Mint'], ['انتعاش الليمون والنعناع في يوم صيفي.', 'Lemon and mint for a summer day.'], 12000, 'citrus', 'sized', { sale: true }),
  // Oud and incense
  seed('cambodi-oud', ['عود كمبودي', 'Cambodian Oud'], ['عود فاخر معتّق من غابات كمبوديا.', 'Aged premium oud from the forests of Cambodia.'], 45000, 'oud', 'sized'),
  seed('oud-oil', ['دهن عود', 'Oud Oil'], ['دهن عود مركّز في قارورة زجاجية صغيرة.', 'Concentrated oud oil in a small glass bottle.'], 38000, 'oud', 'sized', { out: 'last' }),
  seed('royal-bakhoor', ['بخور ملكي', 'Royal Bakhoor'], ['خلطة بخور فاخرة بعبق العود والعنبر.', 'A luxurious incense blend of oud and amber.'], 9500, 'sandal', 'single'),
  seed('oud-chips', ['رقائق عود', 'Oud Chips'], ['رقائق عود طبيعي للتبخير، علبة 50 غرامًا.', 'Natural oud chips for burning, a 50 gram box.'], 28000, 'oud', 'single', { sale: true }),
  seed('incense-burner', ['مبخرة نحاسية', 'Brass Incense Burner'], ['مبخرة من النحاس المنقوش بتصميم تقليدي.', 'A brass incense burner with a traditional engraving.'], 12500, 'box', 'single'),
  seed('amber-dukhoon', ['دخون عنبر', 'Amber Dukhoon'], ['دخون خليجي بالعنبر والمسك.', 'Gulf dukhoon with amber and musk.'], 8500, 'amber', 'single', { out: 'all' }),
  // Gifts
  seed('perfume-gift-set', ['طقم هدية العطور', 'Perfume Gift Set'], ['ثلاثة عطور صغيرة في علبة هدية أنيقة.', 'Three small perfumes in an elegant gift box.'], 26000, 'gift', 'single', { sale: true }),
  seed('oud-gift-box', ['صندوق العود', 'Oud Gift Box'], ['صندوق خشبي يضم عودًا ومبخرة صغيرة.', 'A wooden box with oud and a small burner.'], 52000, 'gift', 'single'),
  seed('candle-trio', ['ثلاث شموع معطرة', 'Scented Candle Trio'], ['ثلاث شموع بروائح الورد والعنبر والصندل.', 'Three candles in rose, amber and sandalwood.'], 15000, 'rose', 'single'),
  seed('room-spray', ['معطر جو', 'Room Spray'], ['معطر جو برائحة العود الخفيف، 200 مل.', 'A light oud room spray, 200 ml.'], 7500, 'sandal', 'single'),
  seed('travel-atomizer', ['بخاخ سفر', 'Travel Atomizer'], ['بخاخ معدني صغير يناسب حقيبة السفر.', 'A small metal atomizer for your travel bag.'], 4500, 'box', 'single'),
  seed('silk-pouch', ['كيس حرير', 'Silk Pouch'], ['كيس من الحرير الطبيعي لحفظ العطور.', 'A natural silk pouch for keeping perfumes.'], 3500, 'musk', 'single'),
  seed('gift-voucher', ['بطاقة هدية', 'Gift Voucher'], ['بطاقة هدية بقيمة 200 ريال.', 'A gift voucher worth 200 riyals.'], 20000, 'gift', 'single'),
  seed('wrapping-kit', ['طقم تغليف', 'Wrapping Kit'], ['ورق وشريط وبطاقة لتغليف الهدية.', 'Paper, ribbon and a card to wrap your gift.'], 2500, 'box', 'single'),
  // Never served: two drafts and two archived products.
  seed('draft-new-blend', ['خلطة تجريبية جديدة', 'New Trial Blend'], ['مسودة لم تُنشر بعد.', 'A draft that is not published yet.'], 19900, 'amber', 'sized', { status: 'draft' }),
  seed('draft-limited-edition', ['إصدار محدود قادم', 'Upcoming Limited Edition'], ['مسودة لإصدار محدود.', 'A draft of a limited edition.'], 39900, 'oud', 'single', { status: 'draft' }),
  seed('archived-old-musk', ['مسك قديم متوقف', 'Discontinued Musk'], ['منتج مؤرشف لم يعد يُباع.', 'An archived product that is no longer sold.'], 11900, 'musk', 'sized', { status: 'archived' }),
  seed('archived-2023-set', ['طقم موسم سابق', 'Last Season Set'], ['طقم مؤرشف من موسم سابق.', 'An archived set from a past season.'], 24900, 'gift', 'single', { status: 'archived' }),
];
