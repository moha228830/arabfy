// The words of the notifications list and the log of the platform team's entries into the store.
import type { Sentence } from './common.ts';

export const NOTICES = {
  'nav.notifications': { ar: 'الإشعارات', en: 'Notifications' },
  'notices.title': { ar: 'الإشعارات', en: 'Notifications' },
  'notices.unread': { ar: '{count} غير مقروء', en: '{count} unread' },
  'notices.allRead': { ar: 'كل إشعاراتك مقروءة', en: 'You have read everything' },
  'notices.markAll': { ar: 'علّم الكل مقروءًا', en: 'Mark all as read' },
  'notices.mark': { ar: 'علّمه مقروءًا', en: 'Mark as read' },
  'notices.new': { ar: 'جديد', en: 'New' },
  'notices.empty': { ar: 'لا إشعارات بعد', en: 'No notifications yet' },
  'notices.empty.hint': { ar: 'تصلك هنا أخبار الطلبات الجديدة وما يحتاج انتباهك.', en: 'News of new orders and anything that needs your attention arrives here.' },
  'notices.more': { ar: 'أظهر المزيد', en: 'Show more' },
  'notices.marked': { ar: 'عُلّمت الإشعارات مقروءة', en: 'Notifications marked as read' },

  'nav.access': { ar: 'دخول الإدارة إلى متجري', en: 'Admin access to my store' },
  'access.title': { ar: 'دخول إدارة المنصة إلى متجرك', en: 'Platform admin access to your store' },
  'access.hint': { ar: 'كلما دخل فريق المنصة إلى متجرك لحل مشكلة سُجّل هنا وقته وسببه. الدخول مؤقت ويظهر لك شريط واضح أثناءه.', en: 'Whenever the platform team enters your store to fix something, the time and the reason are recorded here. An entry is temporary and a clear band shows while it lasts.' },
  'access.empty': { ar: 'لم تدخل الإدارة إلى متجرك قط', en: 'The platform team has never entered your store' },
  'access.when': { ar: 'بدأ', en: 'Started' },
  'access.until': { ar: 'ينتهي', en: 'Ends' },
  'access.reason': { ar: 'السبب', en: 'Reason' },
  'access.state': { ar: 'الحالة', en: 'State' },
  'access.live': { ar: 'جارٍ الآن', en: 'In progress' },
  'access.ended': { ar: 'انتهى', en: 'Ended' },
  'access.label': { ar: 'مرات دخول الإدارة', en: 'Admin entries' },
} as const satisfies Readonly<Record<string, Sentence>>;
