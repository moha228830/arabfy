// The operator's infrastructure screen (#221): every customer's domains, servers and databases, the registrar's orders, the
// restore queue, the shared pool and the provider accounts. Split out of the customer's «الدومينات والاستضافة» centre, which
// keeps only the customer's own part; the rows, the sentences and the actions are the same, on `/api/super/*`.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { el, money, UI_LOCALE } from './dom.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { optionalText, sinceSaid } from './publish-flow.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, toast, registerTab } from './super-kit.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { renderHosting, renderTransfer } from './super-hosting.js';

const STATUS = {
  // Order kinds, beside the states: every word a row prints comes from here.
  registration: 'تسجيل',
  renewal: 'تجديد',
  transfer: 'نقل',
  paid: 'مدفوع · بانتظار التسجيل',
  registering: 'جارٍ التسجيل',
  active: 'نشط',
  expired: 'منتهي',
  failed: 'يحتاج مراجعة',
  // Said to the customer too: «يحتاج إجراء» read as a demand on them.
  'action-required': 'نتابعه الآن',
  'transferred-out': 'منقول للخارج',
  // A quote nobody paid is a draft, and says so: «عرض سعر» read to the
  // founder like a purchase in progress.
  quoted: 'مسوّدة · لم تُدفع',
  'payment-pending': 'بانتظار الدفع',
  // A payment whose amount did not match its order: stopped until a person decides it.
  'payment-review': 'نراجع دفعتك',
  refunded: 'أُعيد المبلغ',
  // A shop whose hosting money is held: nothing is withheld, and nothing is asked.
  held: 'نراجع دفعة تجديده',
  'operator-pending': 'مدفوع · قيد التجديد',
  submitting: 'جارٍ التنفيذ',
  reconciling: 'جارٍ التحقق',
  succeeded: 'مكتمل',
  cancelled: 'ملغي',
  // Closed before it ever worked: the merchant's money goes back in full.
  'refund-owed': 'أُغلق — يُعاد المبلغ',
  healthy: 'سليم',
  due: 'اقترب التجديد',
  urgent: 'تجديد عاجل',
  pending: 'قيد الإعداد',
  queued: 'في قائمة التجهيز',
  assigned: 'اختير المزود',
  creating: 'جارٍ إنشاء الخادم',
  'retry-wait': 'إعادة تلقائية',
  waiting: 'ينتظر المزود',
  ready: 'يعمل لدى المزود',
  provisioning: 'قيد التجهيز',
  running: 'يعمل',
  stopped: 'متوقف',
};

function control(label, className = 'bordered') {
  const button = el('button', className, label);
  button.type = 'button';
  return button;
}

function date(value) {
  if (typeof value !== 'number') return '—';
  return new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: 'medium' }).format(new Date(value));
}

function statePill(value) {
  return el('span', `infra-state state-${value}`, STATUS[value] ?? value ?? '—');
}

function empty(text) {
  return el('div', 'infra-empty', text);
}

function createInfrastructure(sheet) {
  const options = { api, toast, money: (value) => `${Number(value).toLocaleString(UI_LOCALE)} دولار` };
  let adminView;
  let operationView;
  let pendingOperationsOnly = true;
  let busy = false;
  let part = 'overview';
  let watchView;

  function topBar(title, action) {
    const bar = el('div', 'infra-section-head');
    bar.append(el('h3', '', title));
    if (action) bar.append(action);
    return bar;
  }

  async function request(path, init) {
    if (busy) return undefined;
    busy = true;
    render();
    try {
      return await options.api(path, init);
    } catch (error) {
      options.toast(error.message ?? 'تعذّر إكمال العملية.');
      return undefined;
    } finally {
      busy = false;
      render();
    }
  }

  async function refresh() {
    const [admin, operations, watch] = await Promise.all([
      options.api('/api/super/infrastructure'),
      options.api(`/api/super/resource-operations?pending=${pendingOperationsOnly ? '1' : '0'}`).catch(() => undefined),
      options.api('/api/super/watch').catch((error) => ({ error: error.message })),
    ]);
    adminView = admin;
    operationView = operations;
    watchView = watch;
  }

  function domainActions(domain) {
    const actions = el('div', 'infra-row-actions');
    const auto = el('label', 'infra-toggle');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = domain.desiredAutoRenew === true;
    checkbox.disabled = busy;
    checkbox.onchange = async () => {
      const answer = await request(`/api/super/domains/${encodeURIComponent(domain.id)}/auto-renew`, {
        method: 'PATCH',
        body: { enabled: checkbox.checked },
      });
      if (answer) await refresh();
      render();
    };
    auto.append(checkbox, el('span', '', 'تجديد آلي'));
    if (domain.operatorRenewal === false) actions.append(auto);
    if (domain.state === 'active' && domain.autoRenewPending === true) {
      actions.append(el('small', 'infra-cancel-note', 'لم يُطبّق التغيير لدى المسجل بعد'));
    }
    return actions;
  }

  function domainTable(domains) {
    if (!domains?.length) return empty('لا توجد دومينات.');
    const table = el('div', 'infra-table');
    const head = el('div', 'infra-table-head');
    for (const label of ['الدومين', 'الحالة', 'التجديد', 'المشروع', '']) head.append(el('span', '', label));
    table.append(head);
    for (const domain of domains) {
      const row = el('div', 'infra-table-row');
      const name = el('div', 'infra-name');
      name.append(el('b', '', domain.display ?? domain.domain), el('small', '', `ينتهي ${date(domain.expiresAt)}`));
      name.append(el('small', '', domain.ownerId));
      const status = el('div', 'infra-status-stack');
      /**
       * ⚠️ «نشط» is the registrar's word, and it stayed while the site it was
       * linked to no longer received its visitors (audit, 2026-09-30). The
       * site's own reading of the name comes first when it says so.
       */
      if (domain.routing?.kind === 'arrival') {
        const pill = el('span', 'infra-state state-failed', 'لا يصل إلى موقعك');
        pill.title = domain.routing.said;
        status.append(pill, el('small', 'infra-routing-said', `${domain.routing.said} — نعيد فحصه تلقائيًّا كلّ بضع دقائق.`));
      } else {
        status.append(statePill(domain.state), statePill(domain.dnsState ?? 'pending'));
      }
      const renewal = el('div', 'infra-renewal');
      renewal.append(statePill(domain.renewal?.state), el('small', '', domain.renewal?.daysRemaining === undefined ? '—' : `${String(domain.renewal.daysRemaining)} يوم`));
      const assignment = el('span', '', domain.assignment?.projectId ?? 'غير مربوط');
      row.append(name, status, renewal, assignment, domainActions(domain));
      table.append(row);
    }
    return table;
  }

  function ordersTable(orders) {
    if (!orders?.length) return empty('لا توجد عمليات دومين.');
    const table = el('div', 'infra-orders');
    for (const order of orders) {
      // A draft the same domain's paid order replaced is history the customer
      // does not need beside it — two rows for one domain read as two charges.
      const replaced = order.state === 'quoted' && orders.some((other) => other.id !== order.id
        && other.domain === order.domain && !['quoted', 'cancelled'].includes(other.state));
      const reviewOnly = order.state === 'action-required'
        && (order.lastError?.code === 'unconfirmed-submit' || order.lastError?.code === 'renewal-shortfall');
      const operatorRenewal = order.operatorRenewal === true;
      const row = el('div', 'infra-order');
      const copy = el('div', 'infra-name');
      copy.append(el('b', '', order.domain), el('small', '', `${STATUS[order.kind] ?? order.kind} · ${date(order.createdAt)}`));
      // What was paid, when it differs from the price: a code that covered it
      // all is said as such, never as the listed price. Once returned, what had
      // been paid — ⚠️ the listed price stood beside «أعدنا إليك» (review, 2026-09-26).
      const settled = order.paid ?? (order.review?.refundedAt !== undefined ? order.review : undefined);
      const paidLabel = settled?.withCode && settled.amount === 0
        ? 'مجّانًا بكود خصم'
        : settled && settled.amount !== order.amount.amountMinor / 100
          ? `${money({ amountMinor: Math.round(settled.amount * 100), currency: settled.currency }, options.money)} بعد الخصم`
          : money(order.amount, options.money);
      /**
       * ⚠️ A payment that did not match: the order still reads «بانتظار الدفع»
       * on its own, over money that moved (review, 2026-09-26). Said by what
       * happened to the money instead.
       */
      const review = order.review?.open === true
        ? 'payment-review'
        : order.review?.refundedAt !== undefined ? (order.review.costNothing === true ? 'cancelled' : 'refunded') : undefined;
      row.append(copy, statePill(review ?? order.state), el('strong', '', paidLabel));
      if (review !== undefined) {
        row.append(el('small', 'infra-order-note', review === 'payment-review'
          ? 'لم تتطابق دفعتك مع قيمة هذا الطلب، فأوقفناه حتّى يراجعها فريقنا: نُكمله لك أو نعيد إليك المبلغ كاملًا. لا تدفع مرّةً أخرى.'
          : review === 'cancelled'
            ? `ألغينا هذا الطلب في ${date(order.review.refundedAt)} — لم تدفع عليه شيئًا، وأعدنا إليك استعمال الكود.`
            : `أعدنا إليك مبلغ هذا الطلب كاملًا في ${date(order.review.refundedAt)}.`));
      }
      if (replaced) row.append(el('small', 'infra-order-error', 'مسوّدة قديمة — لهذا الدومين طلبٌ مدفوع.'));
      if (operatorRenewal && (order.state === 'operator-pending' || reviewOnly)) {
        const confirm = control('التحقق من التجديد');
        confirm.title = 'بعد تنفيذ التجديد لدى المسجل، يتحقق النظام من المدة المدفوعة قبل الاعتماد';
        confirm.onclick = async () => {
          const answer = await request(`/api/super/domains/orders/${encodeURIComponent(order.id)}/confirm-renewal`, { method: 'POST' });
          if (answer) await refresh();
          render();
        };
        row.append(confirm);
      }
      // A paid order waiting for the sweep can be sent now, too.
      const waiting = order.state === 'paid' && order.nextAttemptAt !== undefined;
      if (!(operatorRenewal && reviewOnly)
        && (order.state === 'action-required' || order.state === 'reconciling' || waiting)) {
        const action = control(order.state === 'reconciling' || reviewOnly ? 'تحقق الآن' : waiting ? 'أرسل الآن' : 'إعادة المحاولة');
        action.onclick = async () => {
          const verb = order.state === 'reconciling' || reviewOnly ? 'reconcile' : 'retry';
          const answer = await request(`/api/super/domains/orders/${encodeURIComponent(order.id)}/${verb}`, { method: 'POST' });
          if (answer) await refresh();
          render();
        };
        row.append(action);
      }
      if (order.lastError?.message) row.append(el('small', 'infra-order-error', order.lastError.message));
      // The registrar's own code, for the operator only — the customer's line
      // above never names who registers or why their account refused.
      if (order.lastError?.code) row.append(el('small', 'infra-order-error', `رمز المسجّل: ${order.lastError.code}`));
      table.append(row);
    }
    return table;
  }

  async function runServerAction(server, action, effectiveAt) {
    const answer = await request(
      `/api/super/servers/${encodeURIComponent(server.id)}/${action}`,
      { method: 'POST', body: effectiveAt === undefined ? {} : { effectiveAt } },
    );
    if (answer) await refresh();
    render();
  }

  function serverActions(server) {
    const actions = el('div', 'infra-row-actions infra-server-actions');
    const instanceState = server.instance?.state;
    if (instanceState === 'running') {
      const restart = control('إعادة تشغيل');
      restart.disabled = busy;
      restart.onclick = () => void runServerAction(server, 'restart');
      const stop = control('إيقاف');
      stop.disabled = busy;
      stop.onclick = () => void runServerAction(server, 'stop');
      actions.append(restart, stop);
    } else if (instanceState === 'stopped') {
      const start = control('تشغيل');
      start.disabled = busy;
      start.onclick = () => void runServerAction(server, 'start');
      actions.append(start);
    }
    // Not over a machine a close already cancelled: only «أغلِقه ويُعاد المبلغ» finishes it.
    if (['action-required', 'failed'].includes(server.state) && !server.closeRaced) {
      const retry = control('إعادة المحاولة');
      retry.disabled = busy;
      retry.onclick = () => void runServerAction(server, 'retry');
      actions.append(retry);
    }
    /**
     * Paid for and never delivered: the way out — its machine cancelled at
     * the provider, the order closed, its payment on «مدفوعات لم تُفعَّل» to
     * lock and return. Two presses: it cannot be taken back.
     */
    if (server.closable) {
      const close = control('أغلِقه ويُعاد المبلغ');
      close.disabled = busy;
      let armed = false;
      close.onclick = () => {
        if (!armed) {
          armed = true;
          close.textContent = 'اضغط مرّةً أخرى — لم يعمل، ويُعاد مبلغه كاملًا';
          setTimeout(() => { armed = false; close.textContent = 'أغلِقه ويُعاد المبلغ'; }, 6000);
          return;
        }
        void runServerAction(server, 'close-refund');
      };
      actions.append(close);
    }
    if (['queued', 'assigned', 'creating', 'reconciling', 'retry-wait', 'waiting', 'ready'].includes(server.state)) {
      const advance = control('تحديث الحالة');
      advance.disabled = busy;
      advance.onclick = () => void runServerAction(server, 'advance');
      actions.append(advance);
    }
    if (server.instance && !server.cancellation && !['cancelled', 'failed', 'refund-owed'].includes(server.state)) {
      const cancelWrap = el('div', 'infra-cancel-server');
      const when = el('input');
      when.type = 'date';
      when.min = new Date().toISOString().slice(0, 10);
      when.value = when.min;
      when.setAttribute('aria-label', 'تاريخ إلغاء الخادم');
      const cancel = control('جدولة الإلغاء');
      cancel.disabled = busy;
      cancel.onclick = () => {
        if (when.value) void runServerAction(server, 'cancel', when.value);
      };
      cancelWrap.append(when, cancel);
      actions.append(cancelWrap);
    }
    if (server.cancellation) {
      actions.append(el('small', 'infra-cancel-note', `الإلغاء في ${date(server.cancellation.effectiveAt)}`));
    }
    return actions;
  }

  function serverTable(servers) {
    if (!servers?.length) return empty('لا توجد خوادم في هذا الحساب.');
    const table = el('div', 'infra-server-list');
    for (const server of servers) {
      const row = el('article', 'infra-server-row');
      const identity = el('div', 'infra-name');
      identity.append(
        el('b', '', server.displayName),
        el('small', '', server.instance?.ipv4 ?? 'لم يُخصّص عنوان بعد'),
      );
      const facts = el('div', 'infra-server-facts');
      facts.append(
        statePill(server.state),
        statePill(server.instance?.state ?? 'pending'),
        el('span', '', `${server.offerId} · ${server.region}`),
      );
      {
        facts.append(el('small', '', `${server.ownerId} · ${server.provider ?? '—'} / ${server.accountId ?? '—'}`));
      }
      row.append(identity, facts, serverActions(server));
      if (server.lastError?.message) row.append(el('p', 'infra-server-error', server.lastError.message));
      table.append(row);
    }
    return table;
  }

  async function runDatabaseAction(database, action) {
    const answer = await request(
      `/api/super/databases/${encodeURIComponent(database.id)}/${action}`,
      { method: 'POST', body: {} },
    );
    if (answer) await refresh();
    render();
  }

  function databaseTable(databases) {
    if (!databases?.length) return empty('لا توجد قواعد بيانات في هذا الحساب.');
    const table = el('div', 'infra-server-list');
    for (const database of databases) {
      const row = el('article', 'infra-server-row infra-database-row');
      const identity = el('div', 'infra-name');
      identity.append(el('b', '', database.projectId), el('small', '', database.database));
      const facts = el('div', 'infra-server-facts');
      facts.append(statePill(database.state), el('span', '', `${database.engine.toUpperCase()} · ${database.region}`));
      facts.append(el('small', '', `${database.provider ?? '—'} / ${database.accountId ?? '—'} · ${database.host ?? '—'}`));
      const actions = el('div', 'infra-row-actions');
      if (database.state === 'action-required') {
        const retry = control('إعادة المحاولة');
        retry.disabled = busy;
        retry.onclick = () => void runDatabaseAction(database, 'retry');
        actions.append(retry);
      }
      if (['queued', 'provisioning', 'retry-wait', 'ready'].includes(database.state)) {
        const refreshState = control('فحص الاتصال');
        refreshState.disabled = busy;
        refreshState.onclick = () => void runDatabaseAction(database, 'advance');
        actions.append(refreshState);
      }
      row.append(identity, facts, actions);
      if (database.lastError?.message) row.append(el('p', 'infra-server-error', database.lastError.message));
      table.append(row);
    }
    return table;
  }

  function serverProvisionForm() {
    const accounts = adminView?.computeAccounts ?? [];
    if (accounts.length === 0) return undefined;
    const form = el('form', 'infra-provision-form');
    const owner = el('input');
    owner.name = 'ownerId';
    owner.placeholder = 'معرّف العميل';
    owner.required = true;
    const project = el('input');
    project.name = 'projectId';
    project.placeholder = 'معرّف المشروع';
    project.required = true;
    const name = el('input');
    name.name = 'displayName';
    name.placeholder = 'اسم الخادم';
    name.required = true;
    const offer = el('select');
    offer.name = 'binding';
    for (const account of accounts) {
      for (const item of account.offers ?? []) {
        for (const region of item.regions ?? []) {
          const option = el('option', '', `${item.offerId} · ${region} · ${account.provider}`);
          option.value = JSON.stringify({ offerId: item.offerId, region, preferredProvider: account.provider });
          offer.append(option);
        }
      }
    }
    if (offer.options.length === 0) return undefined;
    const submit = control('إنشاء الخادم', 'primary');
    submit.type = 'submit';
    form.append(owner, project, name, offer, submit);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const binding = JSON.parse(offer.value);
      const answer = await request('/api/super/servers', {
        method: 'POST',
        body: {
          ownerId: owner.value.trim(),
          projectId: project.value.trim(),
          displayName: name.value.trim(),
          ...binding,
        },
      });
      if (answer) await refresh();
      render();
    };
    return form;
  }

  function databaseProvisionForm() {
    const accounts = adminView?.databaseAccounts ?? [];
    const regions = [...new Set(accounts.flatMap((account) => account.regions ?? []))];
    if (regions.length === 0) return undefined;
    const form = el('form', 'infra-provision-form infra-database-form');
    const owner = el('input');
    owner.placeholder = 'معرّف العميل';
    owner.required = true;
    const project = el('input');
    project.placeholder = 'معرّف المشروع';
    project.required = true;
    const region = el('select');
    for (const value of regions) {
      const option = el('option', '', value);
      option.value = value;
      region.append(option);
    }
    const submit = control('إنشاء قاعدة MySQL', 'primary');
    submit.type = 'submit';
    form.append(owner, project, region, submit);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const answer = await request('/api/super/databases', {
        method: 'POST',
        body: { ownerId: owner.value.trim(), projectId: project.value.trim(), region: region.value },
      });
      if (answer) await refresh();
      render();
    };
    return form;
  }

  /**
   * Merchants waiting for their site's data back — first on the operator's
   * screen, oldest first. Closed by a person once it is settled with the
   * merchant; the platform restores nothing from a merchant's click.
   */
  function restoreQueue(requests) {
    const open = (requests ?? []).filter((asked) => asked.state === 'open');
    if (open.length === 0) return empty('لا طلبات استعادة مفتوحة.');
    const table = el('div', 'infra-table infra-restore-queue');
    for (const asked of open) {
      const row = el('div', 'infra-table-row');
      const name = el('div', 'infra-name');
      name.append(el('b', '', asked.siteName), el('small', '', `${asked.projectId} · ${asked.ownerId}`));
      const said = el('div', 'infra-name');
      said.append(el('span', '', asked.note ?? 'بلا تفاصيل'), el('small', '', `طُلب ${sinceSaid(asked.at)}${asked.quiet ? ' · طلبٌ مكرّرٌ بعد إغلاقٍ قريب' : ''}`));
      /**
       * The copy to restore from, as the platform recorded it — the objects in
       * storage and where the SQLite copies sit — or plainly that there is none.
       */
      const source = el('div', 'infra-name infra-restore-source');
      if (asked.source?.objects?.length) {
        source.append(el('small', '', `أحدث نسخةٍ مثبتة: ${date(asked.source.at)} (أو نسخة الأحد تحت weekly/)`));
        for (const object of asked.source.objects) {
          const line = el('code', '', object);
          line.dir = 'ltr';
          source.append(line);
        }
        if (asked.source.sqlite?.length) {
          source.append(el('small', '', `قواعد SQLite المتّسقة داخل الأرشيف في .nobel-night/ — تُعاد إلى: ${asked.source.sqlite.join('، ')}`));
        }
      } else {
        source.append(el('small', 'srv-warn', 'لا نسخة مثبتة مسجّلة لهذا الموقع — راجع التخزين يدويًّا.'));
      }
      said.append(source);
      const done = control('أُنجز — أغلق الطلب', 'bordered');
      done.disabled = busy;
      done.onclick = async () => {
        const answer = await request(`/api/super/restore-requests/${encodeURIComponent(asked.projectId)}/close`, { method: 'POST', body: {} });
        if (answer) await refresh();
        render();
      };
      row.append(name, said, done);
      table.append(row);
    }
    return table;
  }

  /**
   * The pool's servers — the operator's eyes only: how full each is, since
   * when an empty one sits empty, from when it is let go if it stays so, and a
   * machine the provider holds for the platform's payment.
   */
  function poolTable(servers) {
    if (servers.length === 0) return empty('لا خوادم مشاركة بعد — يُطلب الأوّل مع أوّل مشترك.');
    const table = el('div', 'infra-table infra-pool');
    for (const server of servers) {
      const row = el('div', 'infra-table-row');
      row.dataset.pool = server.id;
      const name = el('div', 'infra-name');
      name.append(el('b', '', server.id), el('small', '', `${String(server.sites)} موقع`));
      const seats = el('div', 'infra-name');
      seats.append(el('span', 'infra-pool-seats', `المقاعد ${String(server.used)}/${String(server.quarters)}`));
      if (server.emptySince !== undefined) seats.append(el('small', 'srv-warn', `فارغ ${sinceSaid(server.emptySince)}`));
      const term = el('div', 'infra-name');
      if (server.endsAt !== undefined) {
        term.append(el('span', '', `${server.endReason === 'emptied' ? 'أُنهي فارغًا' : 'منتهٍ'} — حتّى ${date(server.termEnd ?? server.endsAt)}`));
      } else if (server.closingFrom !== undefined) {
        term.append(el('span', '', `تتجدّد مدّته ${date(server.termEnd)}`), el('small', '', `يُنهى إن بقي فارغًا من ${date(server.closingFrom)}`));
      }
      if (server.unpaidAtProviderSince !== undefined) term.append(el('small', 'srv-warn', `غير مدفوع عند المزوّد ${sinceSaid(server.unpaidAtProviderSince)}`));
      row.append(name, seats, term, statePill(server.state));
      table.append(row);
    }
    return table;
  }

  /** What the platform has found wrong with itself: open now, and a bounded tail of what cleared. */
  function watchPanel() {
    const box = el('div', 'infra-resource-operations');
    if (watchView === undefined || watchView.error !== undefined) {
      box.append(empty(watchView?.error ?? 'لا مراقبة على هذا النشر.'));
      return box;
    }
    if (watchView.open.length === 0) box.append(empty('لا شيء مفتوح — لا عطل تعرفه المنصّة الآن.'));
    for (const incident of watchView.open) {
      const row = el('div', 'resource-line');
      row.append(el('strong', '', incident.what), el('small', '', `${sinceSaid(incident.at)}${incident.detail ? ` · ${incident.detail}` : ''}`));
      box.append(row);
    }
    if (watchView.cleared.length > 0) {
      box.append(el('h4', '', 'انتهى مؤخّرًا'));
      for (const incident of watchView.cleared.slice(0, 10)) {
        const row = el('div', 'resource-line');
        row.append(el('span', '', incident.what), el('small', '', `${date(incident.at)} → ${date(incident.clearedAt)}`));
        box.append(row);
      }
    }
    if (watchView.folded > 0) box.append(el('small', '', `سجلّ جزئيّ: ${String(watchView.folded)} واقعة لم تُحفظ.`));
    return box;
  }

  function adminContent() {
    const main = el('main', 'infra-main');
    if (part === 'overview') {
      main.append(resourceOperationTable());
      main.append(topBar('طلبات الاستعادة'), restoreQueue(adminView?.restoreRequests));
      main.append(topBar('ما وجدته المنصّة في نفسها'), watchPanel());
    } else if (part === 'domains') {
      main.append(topBar('حسابات مزودي الدومينات'));
      const accounts = el('div', 'infra-account-grid');
      for (const account of adminView?.domainAccounts ?? []) {
        const row = el('div', 'infra-account');
        row.append(el('b', '', account.id), el('span', '', account.provider), statePill(account.state), el('small', '', `أولوية ${String(account.priority)}`));
        accounts.append(row);
      }
      main.append(accounts.childElementCount ? accounts : empty('لا توجد حسابات مزودين مفعّلة.'));
      main.append(topBar('عمليات المسجل'), ordersTable(adminView?.domainOrders));
      main.append(topBar('كل الدومينات'), domainTable(adminView?.domains));
    } else if (part === 'servers') {
      main.append(topBar('حسابات مزودي الخوادم'));
      const computeAccounts = el('div', 'infra-account-grid');
      for (const account of adminView?.computeAccounts ?? []) {
        const row = el('div', 'infra-account');
        const offers = optionalText((account.offers ?? []).map((offer) => offer.offerId).join('، ')) ?? 'بلا عروض';
        row.append(
          el('b', '', account.id),
          el('span', '', account.provider),
          statePill(account.state),
          el('small', '', offers),
        );
        computeAccounts.append(row);
      }
      main.append(computeAccounts.childElementCount ? computeAccounts : empty('لا توجد حسابات حوسبة مفعّلة.'));
      const provision = serverProvisionForm();
      if (provision) main.append(topBar('تجهيز خادم جديد'), provision);
      main.append(topBar('الخوادم والعمليات'), serverTable(adminView?.servers));
      // The shared pool, while it is live: seats used of four, empty since, when it closes, unpaid at the provider.
      if (Array.isArray(adminView?.pool)) main.append(topBar('خوادم الاستضافة المشتركة'), poolTable(adminView.pool));
    } else if (part === 'databases') {
      main.append(topBar('حسابات MySQL'));
      const databaseAccounts = el('div', 'infra-account-grid');
      for (const account of adminView?.databaseAccounts ?? []) {
        const row = el('div', 'infra-account');
        row.append(
          el('b', '', account.id),
          el('span', '', account.provider),
          statePill(account.state),
          el('small', '', (account.regions ?? []).join('، ')),
        );
        databaseAccounts.append(row);
      }
      main.append(databaseAccounts.childElementCount ? databaseAccounts : empty('لا توجد حسابات MySQL مفعّلة.'));
      const databaseProvision = databaseProvisionForm();
      if (databaseProvision) main.append(topBar('قاعدة جديدة'), databaseProvision);
      main.append(topBar('قواعد MySQL'), databaseTable(adminView?.databases));
    }
    return main;
  }

  function checkResourceOperation(id) { return async () => {
    const answer = await request(`/api/super/resource-operations/${encodeURIComponent(id)}/check`, { method: 'POST', body: {} });
    if (answer) { await refresh(); render(); }
  }; }
  function resourceOperationTable() {
    const section = el('section', 'infra-resource-operations');
    section.append(el('h3', '', 'متابعة تغييرات DNS والحماية'));
    const filter = control(pendingOperationsOnly ? 'اعرض سجل العمليات' : 'اعرض ما يحتاج تحققًا'); filter.disabled = busy;
    filter.onclick = async () => { pendingOperationsOnly = !pendingOperationsOnly;
      operationView = await request(`/api/super/resource-operations?pending=${pendingOperationsOnly ? '1' : '0'}`); render(); };
    section.append(filter);
    if (operationView === undefined) { section.append(el('p', '', 'تعذّر تحميل سجل العمليات. حدّث بيانات التشغيل.')); return section; }
    const states = { submitted: 'قيد التنفيذ', unknown: 'يحتاج تحققًا', succeeded: 'تم التحقق', failed: 'لم يُنفّذ' };
    for (const operation of operationView.operations ?? []) {
      const row = el('div', 'resource-line');
      row.append(el('strong', '', `${states[operation.state]} · ${operation.kind}`), el('small', '', `${operation.ownerId} · ${operation.resource} · ${date(operation.createdAt)}`));
      if (operation.state === 'submitted' || operation.state === 'unknown') {
        const check = control('تحقق لدى المزوّد'); check.disabled = busy; check.onclick = checkResourceOperation(operation.id); row.append(check);
      }
      section.append(row);
    }
    if ((operationView.operations ?? []).length === 0) section.append(empty(pendingOperationsOnly ? 'لا عمليات تنتظر التحقق.' : 'لا تغييرات مسجلة.'));
    if (operationView.next) {
      const next = control('تحميل المزيد'); next.disabled = busy;
      next.onclick = async () => {
        const page = await request(`/api/super/resource-operations?pending=${pendingOperationsOnly ? '1' : '0'}&after=${encodeURIComponent(operationView.next)}`);
        if (page) operationView = { operations: [...operationView.operations, ...page.operations], next: page.next }; render();
      }; section.append(next);
    }
    return section;
  }

  const PARTS = [['overview', 'نظرة عامّة'], ['hosting', 'استضافة مشروع'], ['transfer', 'استهلاك النقل'], ['domains', 'الدومينات'], ['servers', 'الخوادم'], ['databases', 'قواعد البيانات']];

  function nav() {
    const bar = el('nav', 'row');
    bar.setAttribute('aria-label', 'أجزاء البنية التحتية');
    bar.append(...PARTS.map(([id, label]) => {
      const item = control(label, part === id ? 'primary' : 'bordered');
      item.setAttribute('aria-pressed', String(part === id));
      item.onclick = () => { part = id; render(); };
      return item;
    }));
    return bar;
  }

  /** Hosting and transfer are their own sheets, drawn once per visit to the part; the rest redraw from what was read. */
  function render() {
    const body = part === 'hosting' || part === 'transfer' ? el('div') : adminContent();
    if (part === 'hosting') void renderHosting(body, noticeMs).catch((error) => { body.replaceChildren(empty(error.message)); });
    if (part === 'transfer') void renderTransfer(body).catch((error) => { body.replaceChildren(empty(error.message)); });
    const refreshButton = control('حدّث', 'bordered');
    refreshButton.disabled = busy;
    refreshButton.onclick = async () => { await refresh(); render(); };
    sheet.replaceChildren(el('h2', '', 'البنية التحتيّة'), el('div', 'row'), nav(), body);
    sheet.children[1].append(refreshButton);
    sheet.classList.toggle('is-busy', busy);
  }

  let noticeMs;
  return {
    async start() {
      noticeMs = (await api('/api/super/me')).suspendNoticeMs;
      await refresh();
      render();
    },
  };
}

registerTab('infrastructure', 'البنية التحتيّة', (sheet) => createInfrastructure(sheet).start());
