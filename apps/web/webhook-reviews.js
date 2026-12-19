const STATES = { review: 'تحتاج مراجعة', queued: 'بانتظار الفحص', leased: 'مسندة إلى عامل' };
const REASONS = {
  'connection-changed': 'تغيّر الربط أو الموقع؛ يلزم مراجعة الحساب السابق لدى المزود.',
  'provider-refused': 'رفض المزود طلب التحقق.',
  'not-found': 'لم يظهر الربط في الفحص؛ هذا لا يثبت فشل إنشائه.',
  'ambiguous-endpoints': 'ظهر أكثر من ربط مطابق.',
  'missing-signing-proof': 'لا يتوفر دليل موثوق على مفتاح توقيع الربط.',
  'inventory-incomplete': 'لم يكتمل فحص قائمة المزود.',
  'invalid-response': 'تعذّر اعتماد استجابة المزود.',
  'retry-exhausted': 'بلغ الفحص التلقائي حد محاولاته.',
};
function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Each page replaces its predecessor. Reading a review never retries a
 * registration. Account changes and closing invalidate outstanding reads. */
export function createWebhookReviews(options) {
  const views = new Map();
  let generation = 0;
  function reset() {
    generation++;
    for (const view of views.values()) view.root.replaceChildren();
    views.clear();
  }
  function draw(view) {
    view.root.replaceChildren(element('h3', 'متابعة ربط الدفع'));
    view.root.append(
      element(
        'p',
        'هذه الحالات غير محسومة. يلزم التحقق من المزود قبل إعادة الربط أو إنشاء ربط آخر.',
      ),
    );
    const filters = element('div', undefined, 'infra-row-actions');
    for (const [state, title] of Object.entries(STATES)) {
      const button = element('button', title, state === view.state ? 'on' : '');
      button.type = 'button';
      button.disabled = view.busy;
      button.setAttribute('aria-pressed', String(state === view.state));
      button.onclick = () => {
        view.state = state;
        view.page = undefined;
        void load(view);
      };
      filters.append(button);
    }
    const refresh = element('button', view.busy ? 'جارٍ تحميل الحالات…' : 'تحديث الحالات');
    refresh.type = 'button';
    refresh.disabled = view.busy;
    refresh.onclick = () => {
      void load(view);
    };
    filters.append(refresh);
    view.root.append(filters);
    view.root.setAttribute('aria-busy', String(view.busy));
    if (view.error)
      view.root.append(
        element('p', 'تعذّر تحميل الحالات. أعد التحقق وحدّث المتابعة.', 'infra-server-error'),
      );
    else if (!view.page) view.root.append(element('p', 'لم تُحمّل حالات الربط بعد.'));
    else if (view.page.entries.length === 0)
      view.root.append(element('p', 'لا حالات في هذه الصفحة.'));
    for (const item of view.page?.entries ?? []) {
      const row = element('article', undefined, 'infra-server-row');
      row.append(
        element('b', `${item.integrationId} · ${item.mode === 'live' ? 'حقيقي' : 'اختباري'}`),
      );
      row.append(element('span', item.projectId));
      row.append(element('p', REASONS[item.reason] ?? STATES[item.state] ?? 'يتطلب التحقق.'));
      if (view.scope === 'admin') {
        row.append(element('small', item.ownerId));
        if (item.projectDeleted)
          row.append(element('p', 'المشروع محذوف؛ المراجعة الخارجية ما زالت مطلوبة.'));
        row.append(element('small', `معرّف المحاولة: ${item.attemptId}`));
      }
      view.root.append(row);
    }
    if (view.page?.next) {
      const next = element('button', 'الصفحة التالية');
      next.type = 'button';
      next.disabled = view.busy;
      next.onclick = () => {
        void load(view, view.page.next);
      };
      view.root.append(next);
    }
  }
  async function load(view, after) {
    if (view.busy || !view.root.isConnected) return;
    const epoch = generation,
      identity = options.identity();
    view.busy = true;
    view.error = false;
    draw(view);
    const current = () => epoch === generation && identity === options.identity();
    try {
      const query = new URLSearchParams({ state: view.state });
      if (after !== undefined) query.set('after', after);
      const page = await options.api(
        `${
          view.scope === 'admin' ? options.adminPath : '/api/connections/reviews'
        }?${query}`,
      );
      if (!current()) return;
      if (
        !page ||
        !Array.isArray(page.entries) ||
        page.entries.length > 100 ||
        (page.next !== undefined &&
          (typeof page.next !== 'string' || !/^[A-Za-z0-9_-]{1,384}$/.test(page.next))) ||
        page.entries.some(
          (item) =>
            !item ||
            typeof item.attemptId !== 'string' ||
            typeof item.projectId !== 'string' ||
            typeof item.integrationId !== 'string' ||
            item.state !== view.state ||
            !['test', 'live'].includes(item.mode) ||
            (item.reason !== undefined && typeof item.reason !== 'string') ||
            (item.ownerId !== undefined && typeof item.ownerId !== 'string') ||
            (item.projectDeleted !== undefined && typeof item.projectDeleted !== 'boolean'),
        )
      )
        throw new Error('Invalid review page');
      view.page = page;
    } catch {
      if (!current()) return;
      // A failed refresh cannot leave previous observations looking current.
      view.page = undefined;
      view.error = true;
    } finally {
      if (current()) {
        view.busy = false;
        draw(view);
      }
    }
  }
  function render(scope) {
    if (views.size > 0 && [...views.values()].some((view) => view.identity !== options.identity()))
      reset();
    let view = views.get(scope);
    if (!view) {
      view = {
        scope,
        identity: options.identity(),
        state: 'review',
        root: element('section', undefined, 'infra-webhook-reviews'),
        busy: false,
      };
      views.set(scope, view);
      draw(view);
    }
    return view.root;
  }
  return { render, reset };
}
