// Renders docs/design/permissions.md from the scope vocabulary, the actor
// columns and the registry's store routes (spec 8, 15.1). The doc is generated,
// never edited: test/platform/scopes.test.ts fails when the file differs from
// this output, and rewrites it when UPDATE_PERMISSIONS=1.
import { SCOPES } from '../../src/kernel/actor.ts';
import { keyMayCall } from '../../src/kernel/http/key-access.ts';
import { PERMISSION_COLUMNS } from '../../src/kernel/permissions.ts';
import type { DeclaredRoute } from '../../src/kernel/http/routes.ts';

const ALLOWED = 'مسموح';
const DENIED = 'ممنوع';
const WHO: Readonly<Record<Exclude<DeclaredRoute['access']['kind'], 'store'>, string>> = {
  public: 'أي أحد بلا جلسة',
  principal: 'حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا)',
  platform_admin: 'مدير المنصة من لوحة المدير',
};

function header(first: string): string[] {
  return [`| ${first} | ${PERMISSION_COLUMNS.map((c) => `\`${c.id}\``).join(' | ')} |`, `| --- |${PERMISSION_COLUMNS.map(() => ' --- |').join('')}`];
}

export function renderPermissionDoc(routes: readonly DeclaredRoute[]): string {
  const lines: string[] = [
    '# جدول الصلاحيات',
    '',
    '<!-- مولَّد: لا يُعدَّل باليد. لتحديثه: UPDATE_PERMISSIONS=1 ثم تشغيل test/platform/scopes.test.ts -->',
    '',
    'كل شيء ممنوع ما لم يُسمح به (القسم 8). الخانة تُحسب من قاموس النطاقات الواحد في `src/kernel/actor.ts` ومن مجموعات كل نوع فاعل في `src/kernel/permissions.ts`.',
    '',
    '- `owner`: كل النطاقات في متجره.',
    '- `staff:<مجموعة>`: نطاقات المجموعة (`STAFF_GROUPS`) ومعها القراءة التي تلزم كل كتابة. `staff` (إدارة الأعضاء) لا تملكه مجموعة.',
    '- `ai_job`: ما تترجمه نطاقات مهمة البناء الثلاثة (`theme` و`catalog` و`content`) إلى القاموس الواحد، وهي أعلى ما تحمله مهمة. رمز المهمة الفعلي يحمل مجموعة جزئية من هذا بحسب صلاحية صاحب الطلب.',
    '- `platform_admin`: القراءة في كل متجر للدعم والمراجعة. أفعال المنصة (إيقاف متجر، قبول ظهوره) مسارات `platform_admin` في `/v1/admin` لا نطاقات متجر.',
    '- `api_key`: مفتاح API (القسم 18.12): ما يختاره المالك من كل النطاقات عدا الموظفين والاستوديو. بعض المسارات مغلقة على المفاتيح مهما كانت نطاقاتها (خانتها «ممنوع» في جدول المسارات).',
    '- `app`: لا نطاقات حتى يُثبَّت تطبيق بإذن التاجر. لا يصل إلى أي مسار.',
    '',
    '## النطاقات حسب نوع الفاعل',
    '',
    ...header('النطاق'),
  ];
  for (const scope of SCOPES) {
    lines.push(`| \`${scope}\` |${PERMISSION_COLUMNS.map((c) => ` ${c.scopes.has(scope) ? ALLOWED : DENIED} |`).join('')}`);
  }
  lines.push('', '## مسارات المتجر', '');
  const storeRoutes = routes.filter((r) => r.access.kind === 'store').toSorted((a, b) => a.key.localeCompare(b.key));
  if (storeRoutes.length === 0) {
    lines.push('لا مسارات متجر مسجّلة بعد.');
  } else {
    lines.push(...header('المسار (النطاق)'));
    for (const route of storeRoutes) {
      const scope = route.access.kind === 'store' ? route.access.scope : undefined;
      if (scope === undefined) continue;
      const allows = (c: (typeof PERMISSION_COLUMNS)[number]): boolean => (c.kind === 'api_key' ? keyMayCall(route) : c.scopes.has(scope));
      lines.push(`| \`${route.key}\` (\`${scope}\`) |${PERMISSION_COLUMNS.map((c) => ` ${allows(c) ? ALLOWED : DENIED} |`).join('')}`);
    }
  }
  lines.push('', '## مسارات لا تخص متجرًا', '');
  const others = routes.filter((r) => r.access.kind !== 'store').toSorted((a, b) => a.key.localeCompare(b.key));
  if (others.length === 0) {
    lines.push('لا مسارات من هذا النوع بعد.');
  } else {
    lines.push('| المسار | من يستدعيه |', '| --- | --- |');
    for (const route of others) {
      if (route.access.kind !== 'store') lines.push(`| \`${route.key}\` | ${WHO[route.access.kind]} |`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
