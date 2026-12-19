const TERMINAL = new Set(['done', 'cancelled', 'deferred', 'attention']);
const DONE = {
  publish: 'اكتمل النشر.',
  rollback: 'اكتمل التراجع.',
  unpublish: 'أُلغي النشر.',
  delete: 'حُذف المشروع.',
  purge: 'اكتمل تنظيف بيانات الاستضافة.',
};

/** One bounded account poller. Acceptance is never presented as completion;
 * account changes and late responses cannot update another owner's view. */
export function createPublicationOperations(options) {
  let generation = 0;
  let identity = options.identity();
  let running = false;
  let timer;
  const pending = new Map();
  function reset() {
    generation++;
    running = false;
    identity = options.identity();
    clearInterval(timer);
    timer = undefined;
    pending.clear();
  }
  function observe(projects) {
    if (identity !== options.identity()) reset();
    for (const project of projects) {
      const operation = project.publicationOperation;
      if (
        !operation ||
        typeof operation.id !== 'string' ||
        !Object.hasOwn(DONE, operation.kind) ||
        !['queued', 'working'].includes(operation.state)
      )
        continue;
      if (pending.size >= 16 && !pending.has(operation.id)) break;
      pending.set(operation.id, { projectId: project.projectId, kind: operation.kind });
    }
    if (pending.size > 0 && timer === undefined)
      timer = setInterval(() => {
        void tick();
      }, options.intervalMs ?? 5000);
  }
  async function tick() {
    if (identity !== options.identity()) reset();
    if (running || pending.size === 0) return;
    running = true;
    const epoch = generation;
    const [id, item] = pending.entries().next().value;
    // Rotate before the request: a broken endpoint cannot starve another site.
    pending.delete(id);
    pending.set(id, item);
    try {
      const result = await options.api(
        `/api/projects/${encodeURIComponent(
          item.projectId,
        )}/publication-operations/${encodeURIComponent(id)}`,
      );
      if (epoch !== generation || identity !== options.identity()) return;
      const operation = result?.operation;
      if (
        !operation ||
        operation.id !== id ||
        operation.kind !== item.kind ||
        !['queued', 'working', ...TERMINAL].includes(operation.state)
      )
        throw new Error('Invalid publication receipt');
      if (!TERMINAL.has(operation.state)) return;
      pending.delete(id);
      if (operation.state === 'done') {
        if (item.kind === 'delete') options.onDeleted?.(item.projectId);
        options.toast?.(DONE[item.kind]);
      } else
        options.toast?.(
          operation.state === 'deferred'
            ? 'تجهيز الاستضافة مستمر؛ لا يلزمك دفع جديد.'
            : operation.state === 'cancelled'
            ? 'لم يبدأ تنفيذ الطلب؛ راجع حالته قبل إعادة المحاولة.'
            : 'النتيجة غير محسومة؛ لا تبدأ محاولة أو شراء جديدًا.',
        );
      await options.refresh();
    } catch {
      // Transport failure cannot manufacture a failed or completed operation.
    } finally {
      if (epoch === generation) {
        running = false;
        if (pending.size === 0) {
          clearInterval(timer);
          timer = undefined;
        }
      }
    }
  }
  return { observe, tick, reset };
}
