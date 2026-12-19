function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
function validCorrelation(value) {
  if (value === undefined) return true;
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === 4 &&
    value.provider === 'gmail-api' &&
    ['senderFingerprint', 'effectRef', 'requestHash'].every(
      (key) => typeof value[key] === 'string' && /^[a-f0-9]{64}$/.test(value[key])
    )
  );
}
function validPage(page, kind) {
  return (
    page &&
    typeof page.outboundHold === 'boolean' &&
    Array.isArray(page.entries) &&
    page.entries.length <= 100 &&
    (page.next === undefined ||
      (typeof page.next === 'string' && /^[A-Za-z0-9_-]{1,1024}$/.test(page.next))) &&
    page.entries.every(
      (item) =>
        item &&
        item.kind === kind &&
        item.state === 'unknown' &&
        validCorrelation(item.mailCorrelation) &&
        typeof item.id === 'string' &&
        item.id.length <= 512 &&
        Number.isSafeInteger(item.createdAt) &&
        item.createdAt >= 0 &&
        typeof item.slotHeld === 'boolean' &&
        item.outboundHold === page.outboundHold &&
        typeof item.reviewRef === 'string' &&
        /^[a-f0-9]{64}$/.test(item.reviewRef),
    )
  );
}
/** Review records an observation. It never sends, releases an unknown right,
 * or unfreezes a restored sender. Account changes discard every old response. */
export function createDeliveryReviews(options) {
  let generation = 0;
  const views = new Map();
  function reset() {
    generation++;
    for (const view of views.values()) view.root.replaceChildren();
    views.clear();
  }
  function current(view, epoch) {
    return (
      generation === epoch && views.get(view.kind) === view && view.identity === options.identity()
    );
  }
  function draw(view) {
    view.root.replaceChildren(
      element(
        'h3',
        view.kind === 'alert'
          ? 'مراجعة تنبيهات الإدارة'
          : view.kind === 'confirmation'
          ? 'مراجعة إرسال رموز التأكيد'
          : 'مراجعة إشعارات العملاء',
      ),
    );
    view.root.setAttribute('aria-busy', String(view.busy));
    view.root.append(
      element(
        'p',
        'هذه نتائج إرسال غير محسومة. حفظ المراجعة لا يعيد الإرسال ولا يثبت وصول الرسالة.',
      ),
    );
    const refresh = element('button', view.busy ? 'جارٍ التحميل…' : 'تحديث من البداية');
    refresh.type = 'button';
    refresh.disabled = view.busy;
    refresh.onclick = () => {
      view.after = undefined;
      void load(view);
    };
    view.root.append(refresh);
    if (view.page?.outboundHold)
      view.root.append(
        element(
          'p',
          'الإرسال موقوف بعد الاستعادة؛ يلزم إثبات عزل الكاتب السابق وإعادة التأهيل قبل تشغيله.',
        ),
      );
    if (view.error)
      view.root.append(
        element('p', 'تعذّرت المراجعة. تحقق من صلاحياتك وتحقق المشرف ثم حدّث الحالات.'),
      );
    else if (!view.page) view.root.append(element('p', 'لم تُحمّل الحالات بعد.'));
    else if (view.page.entries.length === 0)
      view.root.append(element('p', 'لا حالات غير محسومة في هذا الجزء.'));
    if (view.message) {
      const status = element('p', view.message);
      status.setAttribute('role', 'status');
      view.root.append(status);
    }
    for (const item of view.page?.entries ?? []) {
      const row = element('article');
      row.className = 'infra-server-row';
      row.append(
        element('b', item.id),
        element(
          'p',
          item.slotHeld
            ? 'حجز الإرسال محفوظ؛ قد يكون الطلب السابق ما زال قائمًا.'
            : 'الطلب لن يعاد تلقائيًا؛ نتيجة وصوله ما زالت مجهولة.',
        ),
      );
      if (item.mailCorrelation) {
        const details = element('details');
        details.className = 'infra-mail-correlation';
        details.append(
          element('summary', 'مرجع محاولة Gmail'),
          element('p', 'هذا مرجع لمطابقة نتيجة المزود؛ لا يثبت قبول الرسالة أو وصولها.'),
          element('code', `<${item.mailCorrelation.effectRef}@nobel.invalid>`),
          element('small', `بصمة الطلب: ${item.mailCorrelation.requestHash}`)
        );
        row.append(details);
      }
      if (item.lastReview)
        row.append(element('small', 'سبق حفظ مراجعة لهذه الحالة؛ نتيجتها ما زالت غير محسومة.'));
      if (item.lastReview?.ref === item.reviewRef) {
        row.append(element('p', 'حُفظت مراجعة الحالة الحالية؛ حدّث الحالات عند توفر دليل جديد.'));
        view.root.append(row);
        continue;
      }
      const form = element('form'),
        label = element('label', 'سبب المراجعة'),
        reason = element('textarea');
      reason.required = true;
      reason.minLength = 3;
      reason.maxLength = 300;
      reason.disabled = view.busy;
      label.append(reason);
      const submit = element('button', 'حفظ المراجعة مع إبقاء النتيجة غير محسومة');
      submit.type = 'submit';
      submit.disabled = view.busy;
      form.append(label, submit);
      form.onsubmit = (event) => {
        event.preventDefault();
        if (!view.busy && reason.value.trim().length >= 3)
          void acknowledge(view, item, reason.value.trim());
      };
      row.append(form);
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
      const page = await options.api(
        `/api/super/delivery-reviews?kind=${view.kind}${
          view.after ? `&after=${encodeURIComponent(view.after)}` : ''
        }`,
      );
      if (!current(view, epoch)) return;
      if (!validPage(page, view.kind)) throw new Error('Invalid delivery review page');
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
  async function acknowledge(view, item, reason) {
    const epoch = generation;
    view.busy = true;
    view.error = false;
    draw(view);
    try {
      const result = await options.api('/api/super/delivery-reviews/acknowledge', {
        method: 'POST',
        body: { kind: view.kind, id: item.id, reviewRef: item.reviewRef, reason },
      });
      if (!current(view, epoch)) return;
      if (
        !result ||
        result.state !== 'unknown' ||
        result.ref !== item.reviewRef ||
        typeof result.receiptId !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(result.receiptId) ||
        typeof result.replayed !== 'boolean'
      )
        throw new Error('Invalid delivery review receipt');
      view.message = result.replayed
        ? 'هذه المراجعة محفوظة سابقًا. النتيجة ما زالت غير محسومة.'
        : 'حُفظت المراجعة. النتيجة ما زالت غير محسومة، ولم يبدأ إرسال جديد.';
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
  function render(kind) {
    if (!['alert', 'notice', 'confirmation'].includes(kind)) throw new Error('Invalid delivery review kind');
    if ([...views.values()].some((view) => view.identity !== options.identity())) reset();
    let view = views.get(kind);
    if (!view) {
      view = { kind, identity: options.identity(), root: element('section'), busy: false };
      view.root.className = 'infra-publication-reviews';
      views.set(kind, view);
      draw(view);
    }
    return view.root;
  }
  return { render, reset };
}
