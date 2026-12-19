const KINDS = {
  publish: 'نشر الموقع',
  rollback: 'الرجوع إلى نسخة سابقة',
  unpublish: 'إيقاف الموقع',
  purge: 'تنظيف بيانات الاستضافة',
  delete: 'حذف المشروع',
};
function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function validPage(page, scope) {
  return (
    page &&
    Array.isArray(page.entries) &&
    page.entries.length <= 200 &&
    (page.next === undefined ||
      (typeof page.next === 'string' && /^[A-Za-z0-9_-]{1,768}$/.test(page.next))) &&
    page.entries.every(
      (item) =>
        item &&
        typeof item.projectId === 'string' &&
        Object.hasOwn(KINDS, item.kind) &&
        ['confirmed-live', 'unknown'].includes(item.state) &&
        Number.isSafeInteger(item.startedAt) &&
        item.startedAt >= 0 &&
        (scope !== 'admin' ||
          (typeof item.ownerId === 'string' &&
            typeof item.projectDeleted === 'boolean' &&
            typeof item.reviewRef === 'string' &&
            /^[a-f0-9]{64}$/.test(item.reviewRef))),
    )
  );
}

/** Reading never dispatches work. A reviewed observation can only reconcile
 * server-derived positive receipts; uncertainty remains held. */
export function createPublicationReviews(options) {
  let generation = 0;
  const views = new Map();
  function reset() {
    generation++;
    for (const view of views.values()) view.root.replaceChildren();
    views.clear();
  }
  function current(view, epoch) {
    return (
      epoch === generation && views.get(view.scope) === view && view.identity === options.identity()
    );
  }
  function draw(view) {
    view.root.replaceChildren(element('h3', 'متابعة نتيجة النشر'));
    view.root.setAttribute('aria-busy', String(view.busy));
    view.root.append(
      element(
        'p',
        'نراجع التنفيذ قبل بدء محاولة أخرى. عدم ظهور الموقع أو انتهاء المهلة لا يثبت أن التنفيذ لم يحدث.',
      ),
    );
    const refresh = element(
      'button',
      view.busy ? 'جارٍ تحميل مراجعات النشر…' : 'تحديث مراجعات النشر',
    );
    refresh.type = 'button';
    refresh.disabled = view.busy;
    refresh.onclick = () => {
      void load(view);
    };
    view.root.append(refresh);
    if (view.error)
      view.root.append(
        element(
          'p',
          'تعذّر تحميل المراجعة. تحقّق من صلاحيتك وتحقق المشرف ثم حدّث الصفحة.',
          'infra-server-error',
        ),
      );
    else if (!view.page) view.root.append(element('p', 'لم تُحمّل مراجعات النشر بعد.'));
    else if (view.page.entries.length === 0)
      view.root.append(
        element(
          'p',
          view.page.next
            ? 'لا مراجعات في هذا الجزء؛ تابع إلى الجزء التالي.'
            : 'لا مراجعات في هذا الجزء.',
        ),
      );
    if (view.message) {
      const message = element('p', view.message);
      message.setAttribute('role', 'status');
      view.root.append(message);
    }
    for (const item of view.page?.entries ?? []) {
      const row = element('article', undefined, 'infra-server-row');
      row.append(element('b', KINDS[item.kind]), element('span', item.projectId));
      row.append(
        element(
          'p',
          item.state === 'confirmed-live'
            ? 'يوجد إيصال دائم يطابق النشر المطلوب.'
            : 'النتيجة غير محسومة؛ يبقى التنفيذ محجوزًا حتى يتوفر دليل موثوق.',
        ),
      );
      if (view.scope === 'admin') {
        row.append(element('small', item.ownerId));
        if (item.projectDeleted)
          row.append(element('p', 'المشروع محذوف؛ التزام التنفيذ ما زال يحتاج مراجعة.'));
        const form = element('form');
        const label = element('label', 'سبب المراجعة');
        const reason = element('textarea');
        reason.required = true;
        reason.minLength = 3;
        reason.maxLength = 300;
        label.append(reason);
        form.append(label);
        const submit = element(
          'button',
          item.state === 'confirmed-live' ? 'تثبيت إيصال النشر' : 'حفظ نتيجة المراجعة',
        );
        submit.type = 'submit';
        submit.disabled = view.busy;
        form.append(submit);
        form.onsubmit = (event) => {
          event.preventDefault();
          if (reason.value.trim().length >= 3 && !view.busy)
            void reconcile(view, item, reason.value.trim());
        };
        row.append(form);
      }
      view.root.append(row);
    }
    if (view.page?.next) {
      const next = element('button', 'الجزء التالي');
      next.type = 'button';
      next.disabled = view.busy;
      next.onclick = () => {
        view.after = view.page.next;
        void load(view);
      };
      view.root.append(next);
    }
  }
  async function load(view) {
    if (view.busy) return;
    const epoch = generation;
    view.busy = true;
    view.error = false;
    view.message = undefined;
    draw(view);
    try {
      const query = view.after ? `?after=${encodeURIComponent(view.after)}` : '';
      const page = await options.api(
        `${
          view.scope === 'admin' ? options.adminPath : '/api/publication-reviews'
        }${query}`,
      );
      if (!current(view, epoch)) return;
      if (!validPage(page, view.scope)) throw new Error('Invalid publication review page');
      view.page = page;
    } catch {
      if (current(view, epoch)) {
        view.page = undefined;
        view.error = true;
      }
    } finally {
      if (current(view, epoch)) {
        view.busy = false;
        draw(view);
      }
    }
  }
  async function reconcile(view, item, reason) {
    const epoch = generation;
    view.busy = true;
    view.error = false;
    draw(view);
    try {
      const result = await options.api(`${options.adminPath}/reconcile`, {
        method: 'POST',
        body: { projectId: item.projectId, reviewRef: item.reviewRef, reason },
      });
      if (!current(view, epoch)) return;
      if (
        !result ||
        !['confirmed-live', 'unknown'].includes(result.state) ||
        typeof result.receiptId !== 'string' ||
        typeof result.replayed !== 'boolean'
      )
        throw new Error('Invalid publication review result');
      view.message = result.replayed
        ? 'هذا إيصال مراجعة سابقة؛ حدّث الحالات لقراءة الالتزام الحالي.'
        : result.state === 'confirmed-live'
        ? 'ثُبّت إيصال المراجعة؛ حدّث الحالات لقراءة النتيجة الحالية.'
        : 'حُفظت المراجعة؛ النتيجة ما زالت غير محسومة ولم يبدأ تنفيذ جديد.';
      // Observations shown before the decision cannot look like current evidence.
      view.page = undefined;
    } catch {
      if (current(view, epoch)) {
        view.page = undefined;
        view.error = true;
      }
    } finally {
      if (current(view, epoch)) {
        view.busy = false;
        draw(view);
      }
    }
  }
  function render(scope) {
    if ([...views.values()].some((view) => view.identity !== options.identity())) reset();
    let view = views.get(scope);
    if (!view) {
      view = {
        scope,
        identity: options.identity(),
        root: element('section', undefined, 'infra-publication-reviews'),
        busy: false,
      };
      views.set(scope, view);
      draw(view);
    }
    return view.root;
  }
  return { render, reset };
}
