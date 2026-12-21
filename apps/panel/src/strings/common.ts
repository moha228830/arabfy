// The words of the panel's frame: the shell, the states every screen shares, statuses and actions.
// Each sentence is written in both languages at once, so a gap cannot be left (test/panel/i18n.test.ts).
export interface Sentence {
  readonly ar: string;
  readonly en: string;
}

export const COMMON = {
  'brand.name': { ar: 'سويها', en: 'Sawiha' },
  'brand.panel': { ar: 'لوحة المتجر', en: 'Store panel' },
  'app.skip': { ar: 'انتقل إلى المحتوى', en: 'Skip to content' },
  'top.back': { ar: 'العودة إلى سويها', en: 'Back to Sawiha' },
  'top.stores': { ar: 'متاجري', en: 'My stores' },
  'top.language': { ar: 'اللغة', en: 'Language' },
  'top.account': { ar: 'الحساب: {email}', en: 'Signed in as {email}' },

  'nav.label': { ar: 'أقسام المتجر', en: 'Store sections' },
  'nav.home': { ar: 'الرئيسية', en: 'Overview' },
  'nav.products': { ar: 'المنتجات', en: 'Products' },
  'nav.collections': { ar: 'التصنيفات', en: 'Collections' },
  'nav.content': { ar: 'المحتوى', en: 'Content' },
  'nav.submissions': { ar: 'رسائل النماذج', en: 'Form messages' },
  'nav.media': { ar: 'الوسائط', en: 'Media' },
  'nav.orders': { ar: 'الطلبات', en: 'Orders' },
  'nav.settings': { ar: 'الإعدادات', en: 'Settings' },
  'nav.staff': { ar: 'الموظفون', en: 'Staff' },
  'nav.soon': { ar: 'قريبًا', en: 'Soon' },

  'stores.title': { ar: 'متاجري', en: 'My stores' },
  'stores.empty': { ar: 'ليس لديك متجر بعد', en: 'You have no store yet' },
  'stores.empty.hint': { ar: 'أنشئ متجرك من الصفحة الرئيسية بوصفه في صندوق الكتابة، ثم عُد إلى هنا.', en: 'Create your store on the main page by describing it in the writing box, then come back here.' },
  'stores.open': { ar: 'افتح المتجر', en: 'Open store' },
  'stores.currency': { ar: 'العملة: {currency}', en: 'Currency: {currency}' },

  'role.owner': { ar: 'مالك', en: 'Owner' },
  'role.staff': { ar: 'موظف', en: 'Staff' },
  'role.platform_admin': { ar: 'مدير المنصة', en: 'Platform admin' },
  'store.status.active': { ar: 'نشط', en: 'Active' },
  'store.status.pending_review': { ar: 'قيد المراجعة', en: 'Under review' },
  'store.status.suspended': { ar: 'موقوف', en: 'Suspended' },
  'store.status.closed': { ar: 'مغلق', en: 'Closed' },
  'store.status.deleted': { ar: 'محذوف', en: 'Deleted' },

  'home.status': { ar: 'حالة المتجر: {status}', en: 'Store status: {status}' },
  'home.products.desc': { ar: 'أضف منتجاتك ومتغيراتها ومخزونها.', en: 'Add your products, their variants and stock.' },
  'home.collections.desc': { ar: 'اجمع المنتجات المتشابهة في تصنيفات.', en: 'Group similar products into collections.' },
  'home.content.desc': { ar: 'أنواع محتوى مخصّصة وإدخالاتها.', en: 'Custom content types and their entries.' },
  'home.submissions.desc': { ar: 'رسائل زوّار متجرك.', en: 'Messages from your store visitors.' },
  'home.media.desc': { ar: 'صور متجرك وملفاته.', en: 'Your store pictures and files.' },
  'home.soon.desc': { ar: 'يصل في مرحلة قادمة.', en: 'Arrives in a later release.' },

  'soon.title': { ar: 'قريبًا', en: 'Coming soon' },
  'soon.body': { ar: 'هذا القسم يصل في مرحلة قادمة، وكل ما سواه يعمل الآن.', en: 'This area arrives in a later release. Everything else works now.' },
  'soon.link': { ar: 'إلى المنتجات', en: 'Go to products' },

  'auth.required.title': { ar: 'سجّل الدخول أولًا', en: 'Sign in first' },
  'auth.required.body': { ar: 'اللوحة تستعمل جلستك من الصفحة الرئيسية. ادخل من هناك ثم عُد إلى هنا.', en: 'The panel uses your session from the main page. Sign in there, then come back.' },
  'auth.required.link': { ar: 'إلى صفحة الدخول', en: 'Go to sign in' },
  'auth.expired.title': { ar: 'انتهت جلستك', en: 'Your session has ended' },
  'notfound.title': { ar: 'الصفحة غير موجودة', en: 'Page not found' },
  'notfound.body': { ar: 'لا يوجد في اللوحة شيء بهذا العنوان.', en: 'There is nothing at this address in the panel.' },
  'notfound.link': { ar: 'إلى متاجري', en: 'Go to my stores' },
  'confirm.title': { ar: 'تأكيد الإجراء', en: 'Confirm the action' },
  'confirm.yes': { ar: 'نعم، تابع', en: 'Yes, go on' },
  'confirm.no': { ar: 'إلغاء', en: 'Cancel' },
  'noaccess.title': { ar: 'لا تملك صلاحية هذه الشاشة', en: 'You have no access to this screen' },
  'noaccess.body': { ar: 'هذا الحساب لا يملك صلاحية فتح هذه الشاشة في هذا المتجر. اطلب من مالك المتجر إضافة الصلاحية إن احتجتها.', en: 'This account has no permission to open this screen in this store. Ask the store owner to add the permission if you need it.' },
  'noaccess.link': { ar: 'إلى الرئيسية', en: 'Go to the overview' },

  'state.loading': { ar: 'جارٍ التحميل…', en: 'Loading…' },
  'state.retry': { ar: 'أعد المحاولة', en: 'Try again' },
  'state.error': { ar: 'تعذّر تحميل هذه الشاشة', en: 'This screen could not be loaded' },
  'state.saving': { ar: 'جارٍ الحفظ…', en: 'Saving…' },
  'error.network': { ar: 'تعذّر الاتصال بالخادم. تحقق من اتصالك وأعد المحاولة.', en: 'Could not reach the server. Check your connection and try again.' },
  'error.bad_response': { ar: 'وصل من الخادم ردّ لا تفهمه اللوحة. أعد المحاولة بعد قليل.', en: 'The server sent a reply the panel could not read. Try again in a moment.' },
  'error.forbidden': { ar: 'ليس لك إذن بهذا الإجراء.', en: 'You do not have permission to do that.' },
  'error.not_found': { ar: 'لم نجد ما تبحث عنه.', en: 'We could not find that.' },
  'error.unknown': { ar: 'حدث خطأ غير متوقع.', en: 'Something went wrong.' },

  'status.draft': { ar: 'مسودة', en: 'Draft' },
  'status.active': { ar: 'منشور', en: 'Published' },
  'status.archived': { ar: 'مؤرشف', en: 'Archived' },

  'action.cancel': { ar: 'ألغِ', en: 'Cancel' },
  'action.back': { ar: 'رجوع', en: 'Back' },
  'page.prev': { ar: 'السابق', en: 'Previous' },
  'page.next': { ar: 'التالي', en: 'Next' },
  'page.of': { ar: 'الصفحة {page} من {pages}', en: 'Page {page} of {pages}' },
  'field.optional': { ar: 'اختياري', en: 'optional' },
  'field.required': { ar: 'مطلوب', en: 'required' },
} as const satisfies Record<string, Sentence>;
