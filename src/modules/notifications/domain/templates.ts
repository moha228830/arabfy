// The mails, in Arabic and in English (spec 14). A template is a sentence with {holes}; the holes are
// filled from the notification's own values and nothing else. A hole with no value is left out, never
// printed as "undefined".
import type { Locale, MailKind, MailParams } from './types.ts';

interface Template {
  readonly subject: string;
  readonly text: string;
}

const TEMPLATES: Readonly<Record<Locale, Readonly<Record<MailKind, Template>>>> = {
  ar: {
    new_order: {
      subject: 'طلب جديد رقم {number} في {storeName}',
      text: 'وصلك طلب جديد رقم {number} بقيمة {total}. ادخل إلى لوحة التحكم لتأكيده.',
    },
    reminder_1h: {
      subject: 'تذكير: الطلب رقم {number} ينتظر تأكيدك',
      text: 'مرّت ساعة والطلب رقم {number} بقيمة {total} ما زال ينتظر تأكيدك. الطلب الذي لا يُؤكَّد في وقته ينتهي.',
    },
    reminder_12h: {
      subject: 'تذكير أخير: الطلب رقم {number} ينتظر تأكيدك',
      text: 'مرّت 12 ساعة والطلب رقم {number} بقيمة {total} ما زال ينتظر تأكيدك. أكّده أو ارفضه قبل أن ينتهي.',
    },
    order_confirmed: {
      subject: 'تم تأكيد طلبك رقم {number} من {storeName}',
      text: 'تم تأكيد طلبك رقم {number} بقيمة {total}. سنبلغك بكل جديد عنه.',
    },
    order_updated: {
      subject: 'تحديث على طلبك رقم {number} من {storeName}',
      text: 'تغيّرت حالة طلبك رقم {number} إلى: {status}.',
    },
    plan_allowance: {
      subject: 'متجرك {storeName} وصل إلى {threshold}% من حد الطلبات الشهري',
      text: 'استقبل متجرك {used} طلبًا من أصل {allowance} في باقتك هذا الشهر، أي {threshold}% من الحد. لن نرفض أي طلب من عملائك، لكن يمكنك ترقية باقتك من لوحة التحكم.',
    },
    webhook_disabled: {
      subject: 'متجرك {storeName}: أُوقف عنوان إشعارات بعد فشل متكرر',
      text: 'فشل الإرسال إلى أحد عناوين الإشعارات {failures} مرة متتالية فأوقفناه. أصلح العنوان ثم شغّله من صفحة المطوّرين في لوحة التحكم.',
    },
  },
  en: {
    new_order: {
      subject: 'New order {number} at {storeName}',
      text: 'You have a new order {number} worth {total}. Open your dashboard to confirm it.',
    },
    reminder_1h: {
      subject: 'Reminder: order {number} is waiting for you to confirm it',
      text: 'An hour has passed and order {number}, worth {total}, is still waiting for you to confirm it. An order that is not confirmed in time expires.',
    },
    reminder_12h: {
      subject: 'Last reminder: order {number} is waiting for you to confirm it',
      text: '12 hours have passed and order {number}, worth {total}, is still waiting for you to confirm it. Confirm or reject it before it expires.',
    },
    order_confirmed: {
      subject: 'Your order {number} at {storeName} is confirmed',
      text: 'Your order {number}, worth {total}, is confirmed. We will tell you about every change.',
    },
    order_updated: {
      subject: 'An update on your order {number} at {storeName}',
      text: 'The status of your order {number} is now: {status}.',
    },
    plan_allowance: {
      subject: 'Your store {storeName} has used {threshold}% of its monthly order allowance',
      text: 'Your store received {used} of the {allowance} orders your plan allows this month, which is {threshold}% of the limit. We will never turn away a shopper, but you can upgrade your plan from the dashboard.',
    },
    webhook_disabled: {
      subject: 'Your store {storeName}: a webhook address was switched off after repeated failures',
      text: 'Sending to one of your webhook addresses failed {failures} times in a row, so we switched it off. Fix the address, then switch it on from the Developers page of your dashboard.',
    },
  },
};

/** How an order status reads to a shopper. */
const STATUS_WORDS: Readonly<Record<Locale, Readonly<Record<string, string>>>> = {
  ar: {
    pending_confirmation: 'بانتظار التأكيد',
    confirmed: 'مؤكَّد',
    completed: 'مكتمل',
    rejected: 'مرفوض',
    expired: 'منتهٍ',
    cancelled: 'ملغى',
    returned: 'مُرجَع',
  },
  en: {
    pending_confirmation: 'waiting for confirmation',
    confirmed: 'confirmed',
    completed: 'completed',
    rejected: 'rejected',
    expired: 'expired',
    cancelled: 'cancelled',
    returned: 'returned',
  },
};

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replaceAll(/\{([a-zA-Z]+)\}/gu, (_hole, key: string) => values[key] ?? '').replaceAll(/\s{2,}/gu, ' ').trim();
}

export interface RenderedMail {
  readonly subject: string;
  readonly text: string;
}

export function renderMail(kind: MailKind, locale: Locale, params: MailParams): RenderedMail {
  const template = TEMPLATES[locale][kind];
  const values: Record<string, string> = {};
  if (params.number !== undefined) values.number = String(params.number);
  if (params.failures !== undefined) values.failures = String(params.failures);
  if (params.total !== undefined) values.total = params.total;
  if (params.storeName !== undefined) values.storeName = params.storeName;
  if (params.threshold !== undefined) values.threshold = String(params.threshold);
  if (params.used !== undefined) values.used = String(params.used);
  if (params.allowance !== undefined) values.allowance = String(params.allowance);
  if (params.status !== undefined) values.status = STATUS_WORDS[locale][params.status] ?? params.status;
  return { subject: fill(template.subject, values), text: fill(template.text, values) };
}
