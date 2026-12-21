// The rest of the sample store's content (spec §11.5): shop, collections,
// custom content and pages. Text is Arabic first, English second.
import type { Bilingual, ImageKey } from './sample-products.ts';

export const SAMPLE_CURRENCY = 'QAR';

export const SAMPLE_SHOP = {
  name: ['عطور الدوحة', 'Doha Scents'] as Bilingual,
  description: ['عطور فاخرة وعود وهدايا جاهزة.', 'Fine perfumes, oud and ready-made gifts.'] as Bilingual,
  email: 'hello@example.test',
  phone: '+974 4000 0000',
  whatsapp: '+974 5000 0000',
};

export interface CollectionSeed {
  readonly handle: string;
  readonly title: Bilingual;
  readonly description: Bilingual;
  readonly image: ImageKey;
  /** Handles in display order. Unpublished ones are listed on purpose and must be skipped. */
  readonly products: readonly string[];
}

export const COLLECTION_SEEDS: readonly CollectionSeed[] = [
  {
    handle: 'perfumes',
    title: ['العطور', 'Perfumes'],
    description: ['عطور فاخرة بأحجام مختلفة.', 'Fine perfumes in several sizes.'],
    image: 'rose',
    products: ['amber-gold', 'white-jasmine', 'orange-blossom', 'taif-rose', 'night-musk', 'morning-dew', 'sea-breeze', 'sandalwood', 'saffron-vanilla', 'citrus-mint', 'draft-new-blend', 'archived-old-musk'],
  },
  {
    handle: 'oud',
    title: ['العود والبخور', 'Oud and Incense'],
    description: ['عود وبخور ودخون من أجود الأنواع.', 'Oud, bakhoor and dukhoon of the finest kinds.'],
    image: 'oud',
    products: ['cambodi-oud', 'oud-oil', 'royal-bakhoor', 'oud-chips', 'incense-burner', 'amber-dukhoon', 'draft-limited-edition'],
  },
  {
    handle: 'gifts',
    title: ['الهدايا', 'Gifts'],
    description: ['هدايا جاهزة للمناسبات كلها.', 'Ready-made gifts for every occasion.'],
    image: 'gift',
    products: ['perfume-gift-set', 'oud-gift-box', 'candle-trio', 'room-spray', 'travel-atomizer', 'silk-pouch', 'gift-voucher', 'wrapping-kit', 'archived-2023-set'],
  },
  {
    handle: 'bestsellers',
    title: ['الأكثر مبيعًا', 'Best Sellers'],
    description: ['ما يطلبه عملاؤنا أكثر من غيره.', 'What our customers ask for most.'],
    image: 'amber',
    products: ['amber-gold', 'white-jasmine', 'cambodi-oud', 'perfume-gift-set', 'night-musk', 'royal-bakhoor', 'draft-new-blend'],
  },
];

export interface EntrySeed {
  readonly id: string;
  /** Text fields by name, Arabic first. */
  readonly fields: Readonly<Record<string, Bilingual>>;
}

export const CONTENT_SEEDS: Readonly<Record<string, readonly EntrySeed[]>> = {
  branches: [
    {
      id: 'branch-doha',
      fields: {
        name: ['فرع الدوحة', 'Doha Branch'],
        address: ['شارع الكورنيش، الدوحة', 'Corniche Street, Doha'],
        phone: ['+974 4400 1001', '+974 4400 1001'],
        hours: ['يوميًا من 10 صباحًا إلى 10 مساءً', 'Daily from 10 am to 10 pm'],
      },
    },
    {
      id: 'branch-lusail',
      fields: {
        name: ['فرع لوسيل', 'Lusail Branch'],
        address: ['مارينا لوسيل، لوسيل', 'Lusail Marina, Lusail'],
        phone: ['+974 4400 1002', '+974 4400 1002'],
        hours: ['يوميًا من 11 صباحًا إلى 11 مساءً', 'Daily from 11 am to 11 pm'],
      },
    },
    {
      id: 'branch-wakrah',
      fields: {
        name: ['فرع الوكرة', 'Al Wakrah Branch'],
        address: ['سوق الوكرة القديم، الوكرة', 'Old Souq Al Wakrah, Al Wakrah'],
        phone: ['+974 4400 1003', '+974 4400 1003'],
        hours: ['من السبت إلى الخميس، 9 صباحًا إلى 9 مساءً', 'Saturday to Thursday, 9 am to 9 pm'],
      },
    },
  ],
  faq: [
    { id: 'faq-delivery', fields: { question: ['كم يستغرق التوصيل؟', 'How long does delivery take?'], answer: ['من يومين إلى أربعة أيام عمل داخل قطر.', 'Two to four working days inside Qatar.'] } },
    { id: 'faq-return', fields: { question: ['هل يمكن إرجاع العطر؟', 'Can I return a perfume?'], answer: ['نعم، خلال سبعة أيام إن كان مغلقًا وبحالته الأصلية.', 'Yes, within seven days if it is sealed and unused.'] } },
    { id: 'faq-gift', fields: { question: ['هل تغلّفون الهدايا؟', 'Do you wrap gifts?'], answer: ['نعم، التغليف متوفر عند الدفع بسعر رمزي.', 'Yes, wrapping is available at checkout for a small fee.'] } },
    { id: 'faq-authentic', fields: { question: ['هل المنتجات أصلية؟', 'Are the products authentic?'], answer: ['كل منتجاتنا أصلية ومصدرها موثّق.', 'All our products are authentic and traceable.'] } },
  ],
};

export interface PageSeed {
  readonly handle: string;
  readonly title: Bilingual;
  /** Plain text; paragraphs are separated by a blank line. */
  readonly body: Bilingual;
}

export const PAGE_SEEDS: readonly PageSeed[] = [
  {
    handle: 'about',
    title: ['من نحن', 'About us'],
    body: [
      'بدأنا في الدوحة بمتجر صغير للعطور والعود.\n\nاليوم نصنع عطورنا ونختار هداياها بعناية، لنقدّم لك ما يليق بمناسباتك.',
      'We started in Doha with a small shop for perfumes and oud.\n\nToday we blend our own scents and choose our gifts with care, so you find what suits your occasion.',
    ],
  },
  {
    handle: 'shipping',
    title: ['الشحن والتوصيل', 'Shipping and delivery'],
    body: [
      'نوصّل داخل قطر خلال يومين إلى أربعة أيام عمل.\n\nالتوصيل مجاني للطلبات التي تزيد على 300 ريال.',
      'We deliver inside Qatar within two to four working days.\n\nDelivery is free on orders above 300 riyals.',
    ],
  },
];
