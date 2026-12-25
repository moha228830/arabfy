// The words m18 added to the panel: the discounts, shipping and payment screens, searching the orders, the orders
// and the money collected on the home, the «start here» list, the links to the store and the builder in the top bar, and
// pausing the store. Written in both languages at once; Arabic has no Latin letter in it (the catalogue test).
import type { Sentence } from './common.ts';

export const M18 = {
  'top.store': { ar: 'متجرك', en: 'Your store' },
  'top.builder': { ar: 'صفحة البناء', en: 'Page builder' },

  'nav.discounts': { ar: 'الخصومات', en: 'Discounts' },
  'nav.shipping': { ar: 'الشحن', en: 'Shipping' },
  'nav.payment': { ar: 'الدفع', en: 'Payment' },
  'home.discounts.desc': { ar: 'كوبونات الخصم التي يكتبها زبائنك عند الطلب.', en: 'Discount coupons your customers type when they order.' },
  'home.shipping.desc': { ar: 'مناطق التوصيل ورسومها.', en: 'Delivery zones and their fees.' },
  'home.payment.desc': { ar: 'تعليمات الدفع اليدوي ورسوم الدفع عند الاستلام.', en: 'Manual payment instructions and the cash on delivery fee.' },
  'discounts.title': { ar: 'الخصومات', en: 'Discounts' },
  'shipping.title': { ar: 'الشحن والتوصيل', en: 'Shipping and delivery' },
  'payment.title': { ar: 'الدفع', en: 'Payment' },
  'payment.manual.title': { ar: 'الدفع اليدوي', en: 'Manual payment' },
  'payment.manual.save': { ar: 'احفظ تعليمات الدفع', en: 'Save the payment instructions' },
  'payment.manual.saved': { ar: 'حُفظت تعليمات الدفع', en: 'Payment instructions saved' },

  'orders.filter.name': { ar: 'اسم الزبون', en: 'Customer name' },
  'orders.filter.from': { ar: 'من يوم', en: 'From day' },
  'orders.filter.to': { ar: 'إلى يوم', en: 'To day' },
  'orders.page': { ar: 'صفحة {page}', en: 'Page {page}' },

  'home.card.orders.today': { ar: 'طلبات اليوم', en: 'Orders today' },
  'home.card.orders.week': { ar: 'طلبات آخر 7 أيام', en: 'Orders, last 7 days' },
  'home.card.orders.hint': { ar: 'بقيمة {total}', en: 'Worth {total}' },
  'home.card.today': { ar: 'المحصّل اليوم', en: 'Collected today' },
  'home.card.week': { ar: 'المحصّل آخر 7 أيام', en: 'Collected, last 7 days' },

  'start.title': { ar: 'ابدأ هنا', en: 'Start here' },
  'start.hint': { ar: 'خطوات قصيرة قبل أن يستقبل متجرك أول طلب.', en: 'A few short steps before your store takes its first order.' },
  'start.product': { ar: 'أضف أول منتج', en: 'Add your first product' },
  'start.zone': { ar: 'حدّد منطقة توصيل', en: 'Set a delivery zone' },
  'start.payment': { ar: 'جهّز طريقة الدفع', en: 'Set up payment' },
  'start.published': { ar: 'انشر متجرك للزبائن', en: 'Publish your store to customers' },
  'start.done': { ar: 'تمّت', en: 'Done' },

  'pause.title': { ar: 'إيقاف المتجر مؤقتًا', en: 'Pause the store' },
  'pause.hint': { ar: 'يرى الزبائن صفحة «مغلق مؤقتًا» ولا يستطيعون إتمام طلب. تستأنف المتجر فيعود كما كان. وليس هذا إغلاقًا: لا يبدأ عدّ الحذف.', en: 'Customers see a «closed for now» page and cannot place an order. Resume the store and it is back as it was. This is not closing it: nothing starts counting down to deletion.' },
  'pause.do': { ar: 'أوقف المتجر مؤقتًا', en: 'Pause the store' },
  'pause.undo': { ar: 'استأنف المتجر', en: 'Resume the store' },
  'pause.confirm': { ar: 'سيرى الزبائن أن المتجر مغلق مؤقتًا، ولن يتمكنوا من الطلب حتى تستأنفه. هل تريد المتابعة؟', en: 'Customers will see that the store is closed for now and cannot order until you resume it. Do you want to go on?' },
  'pause.state': { ar: 'المتجر موقوف مؤقتًا الآن.', en: 'The store is paused now.' },
  'pause.notactive': { ar: 'يمكن إيقاف المتجر بعد أن يصير ظاهرًا للزبائن.', en: 'A store can be paused once it is visible to customers.' },
  'pause.banner': { ar: 'متجرك موقوف مؤقتًا: الزبائن لا يرونه ولا يطلبون منه.', en: 'Your store is paused: customers cannot see it or order from it.' },
  'pause.paused': { ar: 'أُوقف المتجر مؤقتًا', en: 'The store is paused' },
  'pause.resumed': { ar: 'استُؤنف المتجر', en: 'The store is back' },
} as const satisfies Record<string, Sentence>;
