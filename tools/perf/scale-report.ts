// The Arabic Markdown report of the scale-out measurement (scale-out.ts).
import type { FlowReport } from './flows.ts';
import type { StepResult } from './open-loop.ts';
import type { Search } from './scale-plan.ts';
import { ONE_INSTANCE_RPS, ORDER_P95_LIMIT_MS, SCALE_FACTOR } from './scale-limits.ts';
import { holds } from './scale-plan.ts';

export interface ScaleResult {
  readonly finishedAt: string;
  readonly machine: Record<string, unknown>;
  readonly cpus: string | null;
  readonly p95LimitMs: number;
  readonly one: Search;
  readonly two: Search;
  readonly orders: FlowReport;
}

const rows = (tried: readonly StepResult[]): string =>
  tried.map((s) => `| ${String(s.rate)} | ${String(s.sent)} | ${String(s.all.p50Ms)} | ${String(s.all.p95Ms)} | ${String(s.all.p99Ms)} | ${String(s.errors)} | ${holds(s) ? 'نعم' : 'لا'} |`).join('\n');

const verdict = (ok: boolean): string => (ok ? 'تحقق' : 'لم يتحقق');

export function scaleReport(r: ScaleResult, ratio: number, orderP95: number): string {
  const header = '| المعدّل (طلب/ث) | الطلبات | p50 | p95 | p99 | أخطاء | p95 تحت الحد وبلا أخطاء |\n| --- | --- | --- | --- | --- | --- | --- |';
  return `# تقرير التوسّع الأفقي (SCL-18)

> **هذا قياس على الجهاز المذكور أدناه، وليس وعدًا لأي جهاز آخر.** يُعاد بالأمر نفسه على كل خادم قبل الاعتماد على رقمه.

## الجهاز والشروط

- المعالج: ${String(r.machine['cpuModel'])}، ${String(r.machine['cpuCount'])} معالجًا منطقيًا، والذاكرة ${String(r.machine['memoryGiB'])} غ.ب، وNode ${String(r.machine['node'])}.
- تثبيت المعالجات للنسخ: ${r.cpus ?? 'غير مثبّتة'}.
- المولّد في عملية مستقلة، يوزّع الطلبات بالتناوب مباشرة على منافذ النسخ بلا وسيط. قاعدة البيانات واحدة للنسختين.
- الحمل مفتوح (open loop)، والخليط ثلث رئيسية وثلث مجموعة وثلث منتج، على متجر من 500 منتج.
- الشرط: p95 أقل من ${String(r.p95LimitMs)} ملّي ثانية وبلا أي خطأ.
- التاريخ: ${r.finishedAt}.

## نسخة واحدة

${header}
${rows(r.one.tried)}

أعلى معدّل تحقق فيه الشرط: **${String(r.one.highest)} طلبًا في الثانية** (المطلوب ${String(ONE_INSTANCE_RPS)} فأكثر): ${verdict(r.one.highest >= ONE_INSTANCE_RPS)}.

## نسختان

${header}
${rows(r.two.tried)}

أعلى معدّل تحقق فيه الشرط: **${String(r.two.highest)} طلبًا في الثانية**، أي **${String(ratio)}×** النسخة الواحدة (المطلوب ${String(SCALE_FACTOR)}× فأكثر): ${verdict(ratio >= SCALE_FACTOR)}.

## إنشاء الطلب على النسختين

- ${String(r.orders.rate)} وافدًا في الثانية لمدة ${String(r.orders.seconds)} ثانية، وفشل ${String(r.orders.flowsFailed)} منهم في إتمام المشهد.
- p95 لإرسال نموذج الدفع (إنشاء الطلب): **${String(orderP95)} ملّي ثانية** (المطلوب أقل من ${String(ORDER_P95_LIMIT_MS)}): ${verdict(orderP95 < ORDER_P95_LIMIT_MS)}.
- أكبر تأخّر للمولّد: ${String(Math.max(r.orders.generatorLagMaxMs, ...[...r.one.tried, ...r.two.tried].map((s) => s.generatorLagMaxMs)))} ملّي ثانية؛ رقم كبير يعني أن المولّد هو الحدّ لا الخادم.
`;
}
