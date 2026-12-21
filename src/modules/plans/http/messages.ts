// What a person reads for each refusal of the plans (spec 14, PLN-1). The codes are stable English for
// machines; these are the sentences. A limit is refused as an action, and nothing is ever deleted.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const PLANS_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'plan.products_limit': 'وصلت إلى الحد الأقصى للمنتجات في باقتك. لا يُحذف شيء من منتجاتك. رقّ باقتك لإضافة المزيد',
    'plan.stores_limit': 'وصلت إلى الحد الأقصى للمتاجر في باقتك. لا يُحذف شيء من متاجرك. رقّ باقتك لإنشاء متجر آخر',
    'plan.staff_limit': 'وصلت إلى الحد الأقصى للموظفين في باقتك. لا يُزال أحد من فريقك. رقّ باقتك لدعوة المزيد',
    'plan.admin_only': 'هذا الإجراء لمدير المنصة فقط',
    'plan.unknown': 'الباقة غير معروفة',
    'plan.account_invalid': 'رقم الحساب غير صالح',
    'plan.account_not_found': 'الحساب غير موجود',
    'plan.owner_only': 'طلب الترقية لمالك المتجر وحده',
    'plan.upgrade_pending': 'طلب الترقية مفتوح من قبل، وسيصلك ردّ الإدارة قريبًا',
  },
  en: {
    'plan.products_limit': 'You reached the product limit of your plan. None of your products is deleted. Upgrade your plan to add more',
    'plan.stores_limit': 'You reached the store limit of your plan. None of your stores is deleted. Upgrade your plan to create another',
    'plan.staff_limit': 'You reached the staff limit of your plan. No one on your team is removed. Upgrade your plan to invite more',
    'plan.admin_only': 'This action is for platform admins only',
    'plan.unknown': 'That plan does not exist',
    'plan.account_invalid': 'The account id is not valid',
    'plan.account_not_found': 'That account does not exist',
    'plan.owner_only': 'Only the store owner can ask for an upgrade',
    'plan.upgrade_pending': 'Your upgrade request is already open; the platform team will reply soon',
  },
};
