// The words of the banner shown while the platform team is inside a store (UI-9).
import type { Sentence } from './common.ts';

export const ENTRY = {
  'entry.banner': { ar: 'وضع إدارة المنصة: أنت داخل هذا المتجر بصلاحية القراءة فقط، وكل ما تفعله مسجّل في سجل المتجر', en: 'Platform team mode: you are inside this store with read-only access, and everything you do is logged in the store log' },
  'entry.until': { ar: 'ينتهي الدخول عند {time}', en: 'Access ends at {time}' },
  'entry.checking': { ar: 'جارٍ التحقق من الدخول', en: 'Checking the entry' },
  'entry.expired': { ar: 'انتهى الدخول إلى المتجر. ارجع إلى لوحة الإدارة وأعد الدخول إن لزم', en: 'The entry has ended. Go back to the admin console and enter again if needed' },
  'entry.leave': { ar: 'مغادرة المتجر', en: 'Leave the store' },
} as const satisfies Readonly<Record<string, Sentence>>;
