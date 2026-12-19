// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { el, money, UI_LOCALE } from './dom.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { optionalText, checkoutKeyFor, domainOwnerForm, forgetCheckoutKey, siteHealthSaid, sinceSaid } from './publish-flow.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { createResourceCenter } from './resource-center.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { pollEvery } from './polling.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { createWebhookReviews } from './webhook-reviews.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { createPublicationReviews } from './publication-reviews.js';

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

export function createInfrastructureCenter(options) {
  const publicationReviews = createPublicationReviews({api:options.api,identity:()=>options.accountEmail?.()});
  const webhookReviews = createWebhookReviews({ api: options.api, identity: () => options.accountEmail?.() });
  const resources = createResourceCenter({ api: options.api, toast: options.toast, redraw: () => { render(); },
    visible: () => root !== undefined && !root.classList.contains('hidden') });
  let root;
  let tab = 'domains';
  let domainView;
  let serverView;
  let databaseView;
  let quote;
  // Kept outside the panel: `render()` rebuilds it, and a typed code must survive that.
  let quoteCode = '';
  let contactProfile;
  let editingContact = false;
  let busy = false;
  let secretGeneration = 0;
  let accountGeneration = 0;
  let refreshGeneration = 0;
  /** Sent to a payment page: every pay button stays busy until the page goes — a press then is a second checkout. */
  let leaving = false;
  let returnContext;
  let returnTimer;
  // The server journey. Each lives outside `render()`, which rebuilds the DOM
  // on every change and would otherwise forget what the customer chose.
  let serverWizard;
  let serverPanel;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { secretGeneration += 1; if (serverPanel?.kind === 'credentials') { serverPanel = undefined; render(); } }
  });
  /** The one site on a server whose «move» or «remove» question is open. */
  let sitePanel;
  let domainFlow;
  let serverPoll;
  /** The one site whose «اطلب استعادة» question is open, and what its owner typed. */
  let restorePanel;
  /** «نراسلك» only where mail goes: a proved address (`index.html` → `loadEmailConfirmation`). */
  const mailState = () => options.mail?.() ?? 'none';
  const told = (sentence) => (mailState() === 'confirmed' ? sentence : '');

  /**
   * Back from the payment page by the browser's own «back»: the page returns
   * as it was left — its pay button busy for good. It answers again (review,
   * 2026-09-30).
   */
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    leaving = false;
    if (domainFlow?.paying) domainFlow = { ...domainFlow, paying: false };
    if (root && !root.classList.contains('hidden')) render();
  });

  function ensure() {
    if (root) return root;
    root = el('section', 'infra-center hidden');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'إدارة الدومينات والاستضافة');
    document.body.append(root);
    return root;
  }

  function close() {
    webhookReviews.reset();
    publicationReviews.reset();
    accountGeneration += 1;
    refreshGeneration += 1;
    secretGeneration += 1;
    resources.close();
    serverPanel = undefined;
    clearInterval(returnTimer);
    returnTimer = undefined;
    clearInterval(serverPoll);
    serverPoll = undefined;
    clearInterval(progressTimer);
    progressTimer = undefined;
    ensure().classList.add('hidden');
    root.replaceChildren();
  }

  /**
   * Whether the account that started a call is still the one on screen.
   *
   * ⚠️ Every answer awaited here belongs to the account that asked. The panel
   * outlives a sign-out in the same tab, so an answer that arrives after the
   * switch would otherwise be written into the next account's screen — a
   * search, a priced order, or the payment page of somebody else's order.
   * Taken before the call; asked after every `await`.
   */
  function sameAccount() {
    const generation = accountGeneration;
    const account = options.accountEmail?.();
    return () => generation === accountGeneration && account === options.accountEmail?.();
  }

  async function request(path, init) {
    if (busy) return undefined;
    const generation = accountGeneration;
    const account = options.accountEmail?.();
    busy = true;
    render();
    try {
      const result = await options.api(path, init);
      return generation === accountGeneration && account === options.accountEmail?.() ? result : undefined;
    } catch (error) {
      if (generation !== accountGeneration || account !== options.accountEmail?.()) return undefined;
      options.toast(error.message ?? 'تعذّر إكمال العملية.');
      return undefined;
    } finally {
      if (generation === accountGeneration) {
        busy = false;
        render();
      }
    }
  }

  async function refresh() {
    const generation = ++refreshGeneration;
    const account = options.accountEmail?.();
    const accountEpoch = accountGeneration;
    const [domains, servers, databases, contact] = await Promise.all([
      options.api('/api/domains'),
      options.api('/api/servers'),
      options.api('/api/databases'),
      options.api('/api/domains/contact').catch(() => undefined),
    ]);
    if (generation !== refreshGeneration || accountEpoch !== accountGeneration || account !== options.accountEmail?.()) return;
    domainView = domains;
    serverView = servers;
    databaseView = databases;
    contactProfile = contact?.profile;
    watchServers();
  }

  function header() {
    const head = el('header', 'infra-head');
    const title = el('div', 'infra-title');
    title.append(el('span', 'infra-brand', 'سويها'), el('h2', '', 'الدومينات والاستضافة'));
    const dismiss = control('إغلاق', 'infra-close');
    dismiss.onclick = close;
    head.append(title, dismiss);
    return head;
  }

  function tabs() {
    const nav = el('nav', 'infra-tabs');
    const entries = [
      ['domains', 'الدومينات'],
      ['hosting', 'الاستضافة'],
      ['servers', 'الخوادم'],
    ];
    entries.forEach(([id, label]) => {
      const item = control(label, tab === id ? 'on' : '');
      item.onclick = () => { secretGeneration += 1; resources.close(); tab = id; quote = undefined; serverPanel = undefined; domainFlow = undefined; render(); };
      nav.append(item);
    });
    return nav;
  }

  function topBar(title, action) {
    const bar = el('div', 'infra-section-head');
    bar.append(el('h3', '', title));
    if (action) bar.append(action);
    return bar;
  }

  /**
   * A button that pays: while its checkout runs — and after, until the payment
   * page has taken over — it says so, turns, and takes no second press.
   */
  function payButton(label, working) {
    const pay = control(working || leaving ? 'جارٍ التحويل للدفع…' : label, 'primary');
    if (working || leaving) {
      pay.setAttribute('aria-busy', 'true');
      pay.disabled = true;
    }
    return pay;
  }

  /**
   * Buying a domain, as one focused journey: search, the owner's details only
   * when the registrar needs them and they are missing, then review and pay.
   *
   * ⚠️ The screen used to show six things at once to somebody who had chosen
   * «a new domain»: the publish panel, «publish on Sawiha», a search that
   * refused a plain name, the owner form, and two empty tables. Measured from
   * the founder's own screen on 2026-09-23. Everything that is not the next
   * step is now out of the way.
   */
  function domainJourney(project) {
    const wrap = el('section', 'dom-journey');
    const needsOwner = domainFlow.chosen?.contactRequired === true && !contactProfile;
    const labels = ['ابحث واختر', ...(needsOwner || domainFlow.step === 'owner' ? ['بيانات المالك'] : []), 'المراجعة والدفع'];
    const current = domainFlow.step === 'search' ? 1 : domainFlow.step === 'owner' ? 2 : labels.length;
    const bar = el('ol', 'srv-steps');
    labels.forEach((label, index) => {
      const item = el('li', index + 1 === current ? 'on' : index + 1 < current ? 'done' : '');
      item.append(el('span', 'srv-step-n', new Intl.NumberFormat(UI_LOCALE).format(index + 1)), el('span', '', label));
      bar.append(item);
    });
    wrap.append(bar);
    /**
     * ⚠️ A name's yearly reminders go to a proved address only, and a name
     * bought by an account whose address nobody proved was a name nobody
     * would be reminded of — lost at its first renewal (audit, 2026-09-30).
     * The platform refuses the purchase (`unproved('domain')`); this says so
     * before the search, with the way to prove it, instead of after a price.
     */
    if (mailState() === 'unconfirmed' && domainFlow.step !== 'progress') {
      const gate = el('section', 'dom-mail-gate');
      gate.append(
        el('b', '', 'أكّد بريدك قبل شراء دومين'),
        el('p', '', 'نذكّرك عليه قبل انتهاء الدومين كلّ سنة، فلا يضيع منك ولا من زوّارك. يستغرق التأكيد دقيقة: نرسل إليه رمزًا وتكتبه هنا.'),
      );
      const go = control('أكّد بريدي الآن', 'primary');
      go.onclick = () => options.confirmMail?.();
      gate.append(go);
      wrap.append(gate);
    } else if (domainFlow.step === 'search') wrap.append(domainSearchStep());
    else if (domainFlow.step === 'owner') wrap.append(domainOwnerStep());
    else if (domainFlow.step === 'progress') wrap.append(domainProgressStep());
    else wrap.append(domainReviewStep());

    const aside = el('div', 'dom-aside');
    if (project) {
      const later = control('أو انشر الآن بعنوان سويها المجّانيّ، واربط دومينًا لاحقًا', 'dom-link');
      later.onclick = async () => {
        if (await options.resumePublish?.(project.projectId)) close();
      };
      aside.append(later);
    } else {
      const cancel = control('إلغاء', 'dom-link');
      cancel.onclick = () => { domainFlow = undefined; quote = undefined; render(); };
      aside.append(cancel);
    }
    wrap.append(aside);
    return wrap;
  }

  function domainSearchStep() {
    const panel = el('div', 'dom-search');
    const form = el('form', 'dom-search-form');
    const input = el('input');
    input.type = 'search';
    input.placeholder = 'اكتب اسمًا لموقعك، مثل: masrofi';
    input.autocomplete = 'off';
    input.autocapitalize = 'off';
    input.spellcheck = false;
    input.dir = 'ltr';
    input.value = domainFlow.query ?? '';
    input.oninput = () => { domainFlow.query = input.value; };
    const submit = control(domainFlow.searching ? 'يبحث…' : 'ابحث', 'primary');
    submit.type = 'submit';
    submit.disabled = domainFlow.searching === true;
    form.append(input, submit);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) {
        domainFlow = { ...domainFlow, error: 'اكتب اسمًا لنبحث عنه.' };
        render();
        return;
      }
      domainFlow = { ...domainFlow, query: name, searching: true, error: undefined, results: undefined };
      render();
      const current = sameAccount();
      try {
        const answer = await options.api('/api/domains/search', { method: 'POST', body: { domain: name } });
        if (!current()) return;
        domainFlow = { ...domainFlow, searching: false, results: answer.results ?? [] };
      } catch (error) {
        if (!current()) return;
        domainFlow = { ...domainFlow, searching: false, error: error.message ?? 'تعذّر البحث الآن — أعد المحاولة.' };
      }
      render();
    };
    panel.append(form, el('p', 'dom-hint', 'نقترح لك الامتدادات المتاحة وأسعارها. حروفٌ إنجليزيّة وأرقام وشرطة فقط.'));
    if (domainFlow.error) panel.append(el('p', 'srv-error', domainFlow.error));
    if (!domainFlow.searching && !domainFlow.error && document.activeElement?.tagName !== 'INPUT') {
      setTimeout(() => { if (!domainFlow?.results) input.focus(); }, 0);
    }

    const results = domainFlow.results;
    if (results) {
      const open = results.filter((result) => result.purchasable);
      // Taken is taken; a name nobody here sells, or one its registrar did not answer for, is said as that.
      const taken = results.filter((result) => !result.purchasable && result.notOffered === undefined);
      const unchecked = results.filter((result) => !result.purchasable && result.notOffered === 'unchecked');
      const unserved = results.filter((result) => !result.purchasable && result.notOffered === 'unserved');
      const list = el('div', 'dom-results');
      if (open.length === 0) {
        list.append(el('p', 'dom-none', taken.length === results.length
          ? 'كلّ هذه الامتدادات محجوزة. جرّب اسمًا آخر، أو أضف إليه كلمةً مثل app أو kw.'
          : unchecked.length > 0
            ? 'تعذّر التحقّق من بعض الامتدادات الآن — أعد البحث بعد قليل.'
            : 'لا متاح عندنا من هذه الامتدادات الآن — جرّب اسمًا آخر.'));
      }
      open.forEach((result, index) => {
        const row = el('div', `dom-result${index === 0 ? ' best' : ''}`);
        const name = el('div', 'dom-name');
        const title = el('bdi', 'dom-domain', result.domain);
        const tag = el('span', 'dom-tag', index === 0 ? 'متاح · الأنسب' : 'متاح');
        name.append(title, tag);
        const price = el('div', 'dom-price');
        if (result.price) {
          price.append(el('strong', '', money(result.price, options.money)));
          const renew = result.renewalPrice;
          const same = !renew || renew.amountMinor === result.price.amountMinor;
          price.append(el('small', same ? '' : 'dom-renew', same
            ? 'في السنة'
            : `السنة الأولى · ثمّ ${money(renew, options.money)}`));
        }
        const pick = control('اختر', index === 0 ? 'primary' : 'bordered');
        pick.disabled = busy;
        pick.onclick = () => void chooseDomain(result);
        row.append(name, price, pick);
        list.append(row);
      });
      for (const [said, group] of [['محجوز: ', taken], ['تعذّر التحقّق الآن: ', unchecked], ['غير متاح عندنا: ', unserved]]) {
        if (group.length === 0) continue;
        const names = el('p', 'dom-taken');
        names.append(said);
        group.forEach((result, index) => {
          if (index > 0) names.append('، ');
          names.append(el('bdi', '', result.domain));
        });
        list.append(names);
      }
      panel.append(list);
    }
    return panel;
  }

  async function chooseDomain(result) {
    domainFlow = { ...domainFlow, chosen: result };
    if (result.contactRequired && !contactProfile) {
      domainFlow = { ...domainFlow, step: 'owner' };
      render();
      return;
    }
    await quoteChosen();
  }

  async function quoteChosen() {
    const result = domainFlow.chosen;
    if (domainFlow) domainFlow = { ...domainFlow, quoteError: undefined };
    const current = sameAccount();
    let answer;
    try {
      answer = await options.api('/api/domains/quote', {
        method: 'POST',
        body: { domain: result.domain, years: 1, autoRenew: result.operatorRenewal !== true },
      });
    } catch (error) {
      if (!current()) return;
      /**
       * Said where the price would have been. Measured live: a refused quote
       * left «يُحضَّر عرض السعر…» on the screen for good, with the reason gone
       * in a toast.
       */
      if (domainFlow) domainFlow = { ...domainFlow, step: 'review', quoteError: error.message ?? 'تعذّر تحضير السعر الآن — أعد المحاولة.' };
      render();
      return;
    }
    if (!answer || !current()) return;
    quote = answer.order;
    domainFlow = { ...domainFlow, step: 'review' };
    if (returnContext && answer.order?.kind === 'registration') {
      returnContext = { ...returnContext, domainOrderId: answer.order.id };
      options.onDomainOrder?.(answer.order.id);
      watchReturnOrder();
    }
    render();
  }

  function domainOwnerStep() {
    const wrap = el('div', 'dom-owner');
    wrap.append(el('p', 'dom-explain',
      `لتسجيل ${domainFlow.chosen?.domain ?? 'الدومين'} يطلب المسجّل بيانات مالكٍ حقيقيّة (قواعد ICANN). `
      + 'تُحفظ مشفّرةً وتُستعمل لكلّ دومينٍ تشتريه لاحقًا، فلا تُطلب مرّةً أخرى.'));
    wrap.append(contactForm(async () => { await quoteChosen(); }));
    return wrap;
  }

  function domainReviewStep() {
    const wrap = el('div', 'dom-review');
    if (!quote) {
      if (domainFlow.quoteError) {
        wrap.append(el('p', 'srv-error', domainFlow.quoteError));
        const back = control('رجوع', 'bordered');
        back.onclick = () => { domainFlow = undefined; render(); };
        const bar = el('div', 'srv-footer');
        bar.append(back);
        wrap.append(bar);
        return wrap;
      }
      wrap.append(el('p', 'srv-muted', 'يُحضَّر عرض السعر…'));
      return wrap;
    }
    const chosen = domainFlow.chosen;
    const table = el('dl', 'srv-summary');
    const rows = [
      ['الدومين', quote.domain],
      ['المدّة', 'سنة واحدة'],
      ['السعر الآن', money(quote.amount, options.money)],
      ['التجديد', chosen?.renewalPrice ? `${money(chosen.renewalPrice, options.money)} سنويًّا` : '—'],
      ['المالك', contactProfile ? `${contactProfile.contact.postal_info.name} · ${contactProfile.contact.email}` : '—'],
    ];
    for (const [label, value] of rows) {
      const dd = el('dd', '', value);
      if (label === 'الدومين') dd.dir = 'ltr';
      table.append(el('dt', '', label), dd);
    }
    wrap.append(table);
    const code = el('input');
    code.placeholder = 'كود خصم (اختياريّ)';
    code.autocomplete = 'off';
    code.value = quoteCode;
    code.style.textTransform = 'uppercase';
    code.className = 'dom-code';
    code.oninput = () => { quoteCode = code.value; };
    wrap.append(code);
    if (Number.isFinite(quote.quoteExpiresAt)) {
      const until = new Intl.DateTimeFormat(UI_LOCALE, { hour: 'numeric', minute: '2-digit' }).format(new Date(quote.quoteExpiresAt));
      wrap.append(el('p', 'srv-fine', `السعر محجوزٌ لك حتّى ${until}، وإن مضى نحدّثه تلقائيًّا عند الدفع.`));
    }
    wrap.append(el('p', 'srv-fine',
      quote.renewalMode === 'operator'
        ? 'نذكّرك قبل انتهاء السنة لتجدّده من حسابك. ثمن الدومين لا يُستردّ بعد تسجيله؛ وإن تعذّر التسجيل استرددت المبلغ كاملًا.'
        : 'يُجدَّد تلقائيًّا ونذكّرك قبل موعده. ثمن الدومين لا يُستردّ بعد تسجيله؛ وإن تعذّر التسجيل استرددت المبلغ كاملًا.'));
    if (domainView?.payments !== true) wrap.append(el('p', 'infra-alert', 'الدفع الإلكتروني غير مفعّل حاليًا.'));
    const back = control('رجوع', 'bordered');
    back.onclick = () => { domainFlow = { ...domainFlow, step: 'search' }; render(); };
    // Said while it works and after it fails — a press that shows nothing
    // reads as a press that did nothing.
    if (domainFlow.paying) wrap.append(el('p', 'dom-working', 'نحجز الدومين الآن… لا تغلق الصفحة.'));
    if (domainFlow.payError) wrap.append(el('p', 'srv-error', domainFlow.payError));
    const pay = payButton('ادفع واحجز الدومين', domainFlow.paying === true);
    pay.disabled = busy || domainFlow.paying === true || domainView?.payments !== true;
    pay.onclick = () => void checkoutOrder(quote.id);
    back.disabled = domainFlow.paying === true;
    const bar = el('div', 'srv-footer');
    bar.append(back, pay);
    wrap.append(bar);
    return wrap;
  }

  /**
   * After the payment: where the domain is, live. Paid, then with the
   * registrar, then DNS and its certificate, then ready — each with how long
   * it usually takes, re-read every few seconds until it is done.
   */
  function domainProgressStep() {
    const wrap = el('div', 'dom-review');
    const orderId = domainFlow.orderId;
    const order = domainView?.orders?.find((item) => item.id === orderId);
    const domain = domainView?.domains?.find((item) => item.orderId === orderId);
    const failed = order?.state === 'failed' || order?.state === 'action-required' || order?.state === 'cancelled';
    // The owned row exists before the registrar is even asked: only its being
    // active, or the order finished, is registration.
    const registered = domain?.state === 'active' || order?.state === 'succeeded';
    const ready = domain?.state === 'active' && domain?.dnsState === 'active';
    // Registered, and its setup waiting on the team: said, not spun on.
    const dnsStuck = registered && domain?.dnsState === 'action-required';
    const stages = [
      ['تمّ الدفع', 'فوريّ', true],
      ['التسجيل لدى المسجّل', 'عادةً خلال دقائق', registered],
      ['ضبط DNS وشهادة الأمان', 'عادةً دقائق، وقد يصل إلى ساعة', ready],
    ];
    wrap.append(el('h4', '', ready
      ? `${domainFlow.domain} جاهز`
      : failed ? `تعثّر تسجيل ${domainFlow.domain}` : `نسجّل ${domainFlow.domain} الآن`));
    if (failed) {
      /**
       * What became of the money — or of the code — and otherwise the
       * platform's own sentence for the order, never one written here. ⚠️ This
       * said «إن لم يكتمل استرددت المبلغ كاملًا» over money already returned,
       * and over a code that cost nothing (review, 2026-09-26).
       */
      const said = order?.review?.refundedAt !== undefined
        ? order.review.costNothing === true
          ? `ألغينا الطلب في ${date(order.review.refundedAt)} — لم تدفع عليه شيئًا، وأعدنا إليك استعمال الكود.`
          : `أعدنا إليك مبلغ هذا الطلب كاملًا في ${date(order.review.refundedAt)}.`
        : order?.state === 'cancelled' && order.paid === undefined
          // Released because its payment never happened: nothing taken, and nobody following it.
          // ⚠️ Not while money is still held — cancelled, its return not yet written (review, 2026-09-26).
          ? 'لم تكتمل عمليّة الدفع، فلم نُسجّل الطلب — لم يُخصم منك شيء.'
          : order?.lastError?.message ?? 'تعثّر التسجيل، وفريقنا يتابعه الآن — لا يلزمك أيّ دفعٍ آخر.';
      wrap.append(el('p', 'srv-error', said));
    }
    const list = el('ol', 'srv-steps dom-progress');
    let current = false;
    for (const [label, hint, done] of stages) {
      const on = !done && !current && !failed;
      if (on) current = true;
      const item = el('li', done ? 'done' : on ? 'on' : '');
      item.append(el('span', 'srv-step-n', done ? '✓' : on ? '…' : ''), el('span', '', `${label} · ${hint}`));
      list.append(item);
    }
    wrap.append(list);
    if (dnsStuck) wrap.append(el('p', 'srv-fine', `سُجّل النطاق باسمك، وضبطُه ليعمل يحتاج متابعةً من فريقنا الآن${told(' — نراسلك حين يجهز')}، ولا يلزمك أيّ دفعٍ آخر.`));
    if (!failed && order?.lastError?.message) wrap.append(el('p', 'srv-fine', order.lastError.message));
    // «نراسلك» only where mail goes: otherwise the page itself is where the news is.
    if (!ready && !failed) wrap.append(el('p', 'srv-fine', `يمكنك إغلاق هذه الصفحة؛ نكمل التسجيل${optionalText(told(' ونراسلك حين يجهز')) ?? '، وتجد حاله هنا في «دوميناتي»'}.`));
    if (!ready && whatsappOffer && options.whatsapp) {
      const offer = control('اربط واتساب لتصلك الإشعارات عليه أيضًا', 'bordered');
      offer.onclick = () => options.whatsapp.open();
      wrap.append(offer);
    }
    const done = control(ready ? 'تمّ' : 'إلى دوميناتي', ready ? 'primary' : 'bordered');
    done.onclick = () => { clearInterval(progressTimer); progressTimer = undefined; domainFlow = undefined; render(); };
    const bar = el('div', 'srv-footer');
    bar.append(done);
    wrap.append(bar);
    return wrap;
  }

  /**
   * The registrant's details — asked once, sealed, reused for every later domain.
   *
   * The registrar needs all of ICANN's fields, and a customer should type as
   * few as possible: five are asked, the address in the customer's words; the
   * e-mail is the account's; the dial code comes from the country; province
   * and postal code fold away, falling back to the city and to «00000» for the
   * many Gulf addresses that have no postal code in practice.
   */
  function contactForm(onSaved) {
    // The one owner form (`domainOwnerForm`), shared with the publish flow.
    return domainOwnerForm({
      previous: contactProfile?.contact,
      accountEmail: options.accountEmail,
      save: async (body) => (await request('/api/domains/contact', { method: 'PUT', body }))?.profile,
      onSaved: async (profile) => {
        contactProfile = profile;
        editingContact = false;
        await onSaved();
        render();
      },
    });
  }

  /**
   * A quote holds its price for a quarter of an hour. One that ran out while
   * the customer was reading, or fetching a code, is renewed here rather than
   * sent to be refused: the same price goes straight on to payment, and a
   * changed one is shown for them to accept — never charged unseen.
   */
  async function freshQuote() {
    if (!quote || !Number.isFinite(quote.quoteExpiresAt) || Date.now() < quote.quoteExpiresAt - 30_000) return quote;
    const before = quote.amount?.amountMinor;
    const held = quote.id;
    await quoteChosen();
    if (!quote || quote.id === held) return undefined;
    if (quote.amount?.amountMinor !== before) {
      options.toast('تغيّر السعر منذ عرضه — راجع السعر الجديد ثمّ اضغط الدفع.', 7000);
      return undefined;
    }
    return quote;
  }

  async function checkoutOrder(orderId) {
    if (domainFlow?.paying) return;
    if (domainFlow) domainFlow = { ...domainFlow, payError: undefined };
    const current = sameAccount();
    if (quote?.id === orderId) {
      const fresh = await freshQuote();
      if (!fresh || !current()) return;
      orderId = fresh.id;
    }
    domainFlow = domainFlow ? { ...domainFlow, paying: true, payError: undefined } : domainFlow;
    render();
    let answer;
    try {
      answer = await options.api(`/api/domains/orders/${encodeURIComponent(orderId)}/checkout`, {
        method: 'POST',
        body: { code: quoteCode.trim() || undefined },
      });
    } catch (error) {
      /**
       * A refusal is not always «nothing happened». Measured on the founder's
       * purchase: the payment settled and the registrar's answer was late, the
       * call came back 503 — and the screen kept its pay button, which he
       * pressed again. The order is asked where it stands: once paid, the
       * customer is shown its progress, never offered to pay twice.
       */
      if (!current()) return;
      await refresh().catch(() => undefined);
      if (!current()) return;
      const held = domainView?.orders?.find((item) => item.id === orderId);
      if (held !== undefined && !['quoted', 'payment-pending', 'cancelled'].includes(held.state)) {
        quote = undefined;
        quoteCode = '';
        domainFlow = { step: 'progress', orderId, domain: held.domain };
        render();
        watchProgress();
        return;
      }
      domainFlow = domainFlow ? { ...domainFlow, paying: false, payError: error.message ?? 'تعذّر إكمال الطلب — أعد المحاولة.' } : domainFlow;
      render();
      return;
    }
    // ⚠️ Before the payment page above all: a late answer would otherwise send
    // the account now on screen to pay the previous account's order.
    if (!current()) return;
    if (answer.payUrl) {
      localStorage.setItem('nobel.pending-payment', JSON.stringify({
        purchaseId: answer.purchaseId,
        domainOrderId: answer.orderId,
        kind: 'domain',
        createdAt: Date.now(),
      }));
      leaving = true;
      window.location.href = answer.payUrl;
      return;
    }
    if (domainFlow) domainFlow = { ...domainFlow, paying: false };
    // No page to go to — a code worth the whole price settled it here. The
    // customer is shown where it goes from here, not a list to search.
    const bought = quote?.domain ?? domainFlow?.chosen?.domain;
    quote = undefined;
    quoteCode = '';
    domainFlow = { step: 'progress', orderId: answer.orderId ?? orderId, domain: bought };
    await refresh().catch(() => undefined);
    if (!current()) return;
    render();
    watchProgress();
  }

  /**
   * An unpaid registration, picked up where it stopped: a fresh price for the
   * same domain, then straight to the review — code field and pay button —
   * never back through the search the customer already did.
   */
  async function resumeOrder(order) {
    domainFlow = {
      step: 'review',
      chosen: { domain: order.domain, operatorRenewal: order.renewalMode === 'operator', purchasable: true },
    };
    quote = undefined;
    render();
    await quoteChosen();
  }

  let progressTimer;
  /** WhatsApp, while it is on offer: see `whatsappOffer` in the page. */
  let whatsappOffer;
  function watchProgress() {
    clearInterval(progressTimer);
    const generation = accountGeneration;
    const flow = domainFlow;
    const current = () => generation === accountGeneration && domainFlow === flow;
    const offerWhatsApp = async () => {
      const next = await options.whatsapp?.state().catch(() => undefined);
      if (current()) whatsappOffer = next;
    };
    void offerWhatsApp().then(() => { if (current() && !busy && domainFlow?.step === 'progress') render(); });
    progressTimer = pollEvery(async () => {
      if (!current()) return;
      if (whatsappOffer) await offerWhatsApp();
      if (domainFlow?.step !== 'progress' || ensure().classList.contains('hidden')) {
        clearInterval(progressTimer);
        progressTimer = undefined;
        return;
      }
      try {
        const next = await options.api('/api/domains');
        if (!current()) return;
        domainView = next;
      } catch {
        return;
      }
      const domain = domainView?.domains?.find((item) => item.orderId === domainFlow.orderId);
      const order = domainView?.orders?.find((item) => item.id === domainFlow.orderId);
      if ((domain?.state === 'active' && domain?.dnsState === 'active') || domain?.dnsState === 'action-required'
        || ['failed', 'cancelled', 'action-required'].includes(order?.state)) {
        clearInterval(progressTimer);
        progressTimer = undefined;
      }
      if (!busy) render();
    }, 5_000);
  }

  function returnPanel() {
    const project = options.getProjects().find((item) => item.projectId === returnContext?.projectId);
    if (!project) return undefined;
    const panel = el('section', 'infra-return');
    const copy = el('div', 'infra-return-copy');
    copy.append(el('b', '', `إكمال نشر ${project.name}`));
    const order = domainView?.orders?.find((item) => item.id === returnContext.domainOrderId);
    const domain = domainView?.domains?.find((item) => item.orderId === returnContext.domainOrderId);
    const ready = domain?.state === 'active' && domain.dnsState === 'active';
    const failed = order?.state === 'action-required';
    // A quote nobody paid is not an order in progress: saying «DNS قيد الإعداد»
    // over it told the founder a purchase was underway that never happened.
    const paidSibling = domainView?.orders?.find((item) => item.id !== order?.id && item.domain === order?.domain
      && !['quoted', 'payment-pending', 'cancelled'].includes(item.state));
    if (paidSibling && returnContext) {
      // The draft this panel was opened on was paid for under a newer order:
      // follow that one.
      returnContext = { ...returnContext, domainOrderId: paidSibling.id };
      return returnPanel();
    }
    const unpaid = order?.state === 'quoted' || order?.state === 'payment-pending';
    /**
     * ⚠️ A payment that did not match: this read «مسوّدةٌ لم تُدفع — لم
     * يُخصم شيء» with «أعد الطلب» under it — false, and an invitation to pay
     * twice (review, 2026-09-26). What happened to the money, and no way to
     * pay for the same order again.
     */
    if (order?.review !== undefined) {
      copy.append(el('span', '', order.review.open === true
        ? `لم تتطابق دفعتك مع قيمة طلب ${order.domain}، فأوقفناه حتّى يراجعها فريقنا — نُكمله لك أو نعيد إليك المبلغ كاملًا. لا تدفع مرّةً أخرى.`
        : order.review.costNothing === true
          // Paid in full with a code: cancelled, nothing to return but the code's use.
          ? `ألغينا طلب ${order.domain} في ${date(order.review.refundedAt)} — لم تدفع عليه شيئًا، وأعدنا إليك استعمال الكود. ابحث عنه من جديد إن أردته.`
          : `أعدنا إليك مبلغ طلب ${order.domain} كاملًا في ${date(order.review.refundedAt)}. ابحث عنه من جديد إن أردته.`));
      const actions = el('div', 'infra-return-actions');
      const platform = control('النشر بعنوان سويها');
      platform.disabled = busy;
      platform.onclick = async () => {
        if (await options.resumePublish?.(project.projectId)) close();
      };
      actions.append(platform);
      panel.append(copy, actions);
      return panel;
    }
    if (unpaid) {
      copy.append(el('span', '', `طلب ${order.domain} مسوّدةٌ لم تُدفع — لم يُخصم شيء. أعد الطلب لتدفع بسعرٍ محدَّث.`));
      const actions = el('div', 'infra-return-actions');
      const finish = control('أعد الطلب', 'primary');
      finish.disabled = busy;
      finish.onclick = () => void resumeOrder(order);
      const platform = control('النشر بعنوان سويها');
      platform.onclick = async () => {
        if (await options.resumePublish?.(project.projectId)) close();
      };
      actions.append(finish, platform);
      panel.append(copy, actions);
      return panel;
    }
    copy.append(el('span', '', ready
      ? `${domain.display ?? domain.domain} جاهز للربط بالمشروع.`
      : order?.state === 'cancelled'
        ? 'أُلغيت دفعة هذا الطلب. ابحث عن الدومين مجددًا للحصول على عرض جديد، أو تابع بعنوان سويها.'
      : failed
        ? 'طلب الدومين يحتاج مراجعة. يمكنك متابعة النشر بعنوان سويها الآن، وسيبقى الدومين في حسابك.'
        : returnContext.domainOrderId
          ? `حالة الطلب: ${STATUS[order?.state] ?? 'قيد المتابعة'} · DNS: ${STATUS[domain?.dnsState] ?? 'قيد الإعداد'}`
          : 'اختر دومينًا وأكمل شراءه، أو تابع النشر بعنوان سويها.'));
    const actions = el('div', 'infra-return-actions');
    if (returnContext.domainOrderId) {
      const resume = control('متابعة النشر بهذا الدومين', 'primary');
      resume.disabled = !ready || busy;
      resume.onclick = async () => {
        if (await options.resumePublish?.(project.projectId, domain.id)) close();
      };
      actions.append(resume);
    }
    const platform = control('النشر بعنوان سويها');
    platform.disabled = busy;
    platform.onclick = async () => {
      if (await options.resumePublish?.(project.projectId)) close();
    };
    actions.append(platform);
    panel.append(copy, actions);
    return panel;
  }

  function watchReturnOrder() {
    clearInterval(returnTimer);
    returnTimer = undefined;
    const orderId = returnContext?.domainOrderId;
    if (!orderId) return;
    const generation = accountGeneration;
    returnTimer = pollEvery(async () => {
      if (ensure().classList.contains('hidden') || busy) return;
      try {
        const next = await options.api('/api/domains');
        if (generation !== accountGeneration || ensure().classList.contains('hidden') || returnContext?.domainOrderId !== orderId) return;
        const previousOrder = domainView?.orders?.find((item) => item.id === orderId);
        const nextOrder = next?.orders?.find((item) => item.id === orderId);
        const previousDomain = domainView?.domains?.find((item) => item.orderId === orderId);
        const nextDomain = next?.domains?.find((item) => item.orderId === orderId);
        domainView = next;
        if (previousOrder?.state !== nextOrder?.state
          || previousDomain?.state !== nextDomain?.state || previousDomain?.dnsState !== nextDomain?.dnsState) {
          if (editingContact) {
            const current = ensure().querySelector('.infra-return');
            const updated = returnPanel();
            if (current && updated) current.replaceWith(updated);
          } else render();
        }
        if ((nextDomain?.state === 'active' && nextDomain.dnsState === 'active') || nextOrder?.state === 'cancelled') {
          clearInterval(returnTimer);
          returnTimer = undefined;
        }
      } catch {
        // Keep the last known order state visible; the next tick can recover.
      }
    }, 5_000);
  }

  function projectSelect(domain) {
    const wrap = el('div', 'infra-assignment');
    const select = el('select');
    const none = el('option', '', 'غير مربوط');
    none.value = '';
    select.append(none);
    for (const project of options.getProjects()) {
      const option = el('option', '', project.name);
      option.value = project.projectId;
      option.selected = domain.assignment?.projectId === project.projectId;
      select.append(option);
    }
    select.disabled = domain.state !== 'active' || domain.dnsState !== 'active' || busy;
    select.onchange = async () => {
      const projectId = select.value;
      const answer = projectId
        ? await request(`/api/domains/${encodeURIComponent(domain.id)}/assignment`, { method: 'POST', body: { projectId } })
        : await request(`/api/domains/${encodeURIComponent(domain.id)}/assignment`, { method: 'DELETE' });
      if (answer) await refresh();
      render();
    };
    wrap.append(select);
    return wrap;
  }

  function domainActions(domain) {
    const actions = el('div', 'infra-row-actions');
    if (domain.state === 'active' && domain.dnsState === 'active') {
      const records = control('سجلات DNS'); records.disabled = busy;
      records.onclick = () => void resources.open('domains', domain.id, domain.display ?? domain.domain);
      actions.append(records);
    }
    const auto = el('label', 'infra-toggle');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = domain.desiredAutoRenew === true;
    checkbox.disabled = busy;
    checkbox.onchange = async () => {
      const answer = await request(`/api/domains/${encodeURIComponent(domain.id)}/auto-renew`, {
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

    if ((domain.renewal?.state === 'due' || domain.renewal?.state === 'urgent')) {
      const renew = control('تجديد');
      renew.onclick = async () => {
        const answer = await request(`/api/domains/${encodeURIComponent(domain.id)}/renew`, { method: 'POST', body: { years: 1 } });
        if (answer) quote = answer.order;
        render();
      };
      actions.append(renew);
    }
    if (domain.renewal?.state === 'expired') {
      const restore = control('استعادة');
      restore.onclick = async () => {
        const answer = await request(`/api/domains/${encodeURIComponent(domain.id)}/restore`, { method: 'POST' });
        if (answer) quote = answer.order;
        render();
      };
      actions.append(restore);
    }
    return actions;
  }

  function domainTable(domains) {
    if (!domains?.length) return empty('لا توجد دومينات في حسابك.');
    const table = el('div', 'infra-table');
    const head = el('div', 'infra-table-head');
    for (const label of ['الدومين', 'الحالة', 'التجديد', 'المشروع', '']) head.append(el('span', '', label));
    table.append(head);
    for (const domain of domains) {
      const row = el('div', 'infra-table-row');
      const name = el('div', 'infra-name');
      name.append(el('b', '', domain.display ?? domain.domain), el('small', '', `ينتهي ${date(domain.expiresAt)}`));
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
      const assignment = projectSelect(domain);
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
      if (replaced) continue;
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
      // A quote nobody paid is one press from payment, with a fresh price —
      // unless the same domain already has a paid order, which is the one to
      // follow: the draft is then only history.
      if (replaced) row.append(el('small', 'infra-order-error', 'مسوّدة قديمة — لهذا الدومين طلبٌ مدفوع.'));
      if (!replaced && order.kind === 'registration' && order.state === 'quoted'
        && domainView?.registrationEnabled === true && domainView?.roads?.buy === true) {
        const resume = control('أعد الطلب', 'primary');
        resume.disabled = busy;
        resume.onclick = () => void resumeOrder(order);
        row.append(resume);
      }
      if (order.lastError?.message) row.append(el('small', 'infra-order-error', order.lastError.message));
      table.append(row);
    }
    return table;
  }

  function domainsView() {
    const main = el('main', 'infra-main');
    const project = returnContext && !returnContext.domainOrderId
      ? options.getProjects().find((item) => item.projectId === returnContext.projectId)
      : undefined;
    /**
     * Whether a name may be bought here, now — the platform's one answer
     * (`domainRoads.ts`), the publish flow's too. ⚠️ This screen asked only
     * whether a registrar was wired, and sold a free-plan merchant a name that
     * nothing they could own would link (audit, 2026-09-30).
     */
    const selling = domainView?.registrationEnabled === true;
    const buying = selling && domainView?.roads?.buy === true;
    // Arriving from «publish with a new domain» starts the journey at once:
    // the choice was already made, so the screen does not ask it again.
    if (project && domainFlow === undefined && buying) {
      domainFlow = { step: 'search', query: '' };
    }
    if (domainFlow !== undefined && buying) {
      main.append(topBar(project ? `دومينٌ لمشروع «${project.name}»` : 'دومينٌ جديد'));
      main.append(domainJourney(project));
      return main;
    }

    const pendingReturn = returnContext?.domainOrderId ? returnPanel() : undefined;
    if (pendingReturn) main.append(pendingReturn);
    const buy = control('اشترِ دومينًا', 'primary');
    buy.disabled = !buying;
    buy.onclick = () => { domainFlow = { step: 'search', query: '' }; render(); };
    main.append(topBar('دوميناتي', selling ? buy : undefined));
    // Closed, said once, in the platform's own words — beside the button it closes, never a promise under it.
    const closed = selling && !buying ? domainView?.roads?.reason : undefined;
    const domains = domainView?.domains ?? [];
    if (domains.length > 0) {
      if (closed) main.append(el('p', 'infra-road-closed', closed));
      main.append(domainTable(domains));
    } else {
      const intro = el('section', 'srv-intro');
      intro.append(
        el('h4', '', 'دومينٌ باسمك لموقعك'),
        el('p', '', closed ?? 'ابحث عن اسمٍ متاح، وادفعه، ونربطه بموقعك تلقائيًّا مع شهادة الأمان — بلا إعداداتٍ تقنيّة.'),
      );
      if (buying) {
        const first = control('ابحث عن دومين', 'primary');
        first.onclick = () => { domainFlow = { step: 'search', query: '' }; render(); };
        intro.append(first);
      }
      main.append(intro);
    }
    const orders = domainView?.orders ?? [];
    if (orders.length > 0) {
      const log = el('details', 'dom-log');
      log.append(el('summary', '', `سجلّ العمليات (${new Intl.NumberFormat(UI_LOCALE).format(orders.length)})`), ordersTable(orders));
      main.append(log);
    }
    if (contactProfile) {
      const owner = el('details', 'dom-log');
      owner.append(el('summary', '', 'بيانات مالك الدومينات'));
      if (editingContact) {
        owner.open = true;
        owner.append(contactForm(async () => undefined));
      } else {
        const contact = contactProfile.contact;
        const edit = control('تعديل', 'bordered');
        edit.onclick = () => { editingContact = true; render(); };
        owner.append(el('p', 'infra-contact-summary', `${contact.postal_info.name} · ${contact.email}`), edit);
      }
      main.append(owner);
    }
    return main;
  }

  /**
   * «What can the merchant do from here when it tires» — one card per site:
   * whether it answers its visitors (`siteHealth.ts`), its last copy kept off
   * the machine it runs on and whether that copy was proved, and «اطلب
   * استعادة». ⚠️ This tab was a table whose state column printed the
   * platform's identifiers («live», «start»), and nothing after launch —
   * not health, not backups — was anywhere (audit, 2026-09-30).
   */
  function siteCareCard(project) {
    const card = el('article', 'site-care');
    card.dataset.project = project.projectId;
    const care = project.care ?? {};
    const head = el('header', 'site-care-head');
    const title = el('div', 'site-care-title');
    const name = el('b', '', project.name);
    name.setAttribute('translate', 'no');
    title.append(name);
    if (project.liveUrl) {
      const address = el('small', 'site-care-url', project.liveUrl.replace(/^https?:\/\//, ''));
      address.dir = 'ltr';
      title.append(address);
    } else {
      title.append(el('small', '', 'غير منشور بعد'));
    }
    const health = project.publishedAt ? siteHealthSaid(care.health) : undefined;
    const [label, tone] = health
      ? [health.label, health.tone === 'ok' ? 'active' : health.tone === 'bad' ? 'failed' : health.tone === 'wait' ? 'pending' : 'due']
      : project.publishedAt ? ['منشور', ''] : ['غير منشور', ''];
    const badge = el('span', `infra-state state-${tone}`, label);
    badge.setAttribute('role', 'status');
    head.append(title, badge);
    card.append(head);
    if (health?.note) card.append(el('p', `site-care-note ${health.tone}`, health.note));

    const facts = el('dl', 'site-care-facts');
    const fact = (term, value) => { facts.append(el('dt', '', term), el('dd', '', value)); };
    fact('الباقة', project.planLabel ?? '—');
    // The dashboard card's own sentence for the subscription (`hostingNote`) — nothing while it is simply running.
    const standing = options.standingSaid?.(project.standing);
    if (standing) fact('الاشتراك', standing.short);
    /**
     * Its last copy, said as what it is: proved by restoring it, or kept and
     * not yet proved. Nothing is claimed for a site with no copy on record —
     * the team is asked instead.
     */
    const copy = care.lastCopy;
    fact('آخر نسخة احتياطيّة', copy
      ? `${sinceSaid(copy.at, Date.now(), 'قبل')} · ${copy.verified ? 'تحقّقنا منها بالاستعادة' : 'محفوظة ولم يكتمل التحقّق منها'}`
      : 'لا نسخة مسجّلة لهذا الموقع بعد');
    card.append(facts);

    const actions = el('div', 'site-care-actions');
    const open = control('فتح المشروع');
    open.onclick = () => { close(); options.openProject(project.projectId, project.name); };
    actions.append(open);
    if (care.restore) {
      card.append(el('p', 'site-care-asked', `طلبت استعادة بيانات هذا الموقع ${sinceSaid(care.restore.at)} — الطلب عند فريقنا، ويتواصل معك${told(' على بريدك')} ليتّفق معك على النسخة قبل أيّ تغيير.`));
    } else if (project.publishedAt) {
      const ask = control('اطلب استعادة', 'bordered');
      ask.disabled = busy;
      ask.onclick = () => { restorePanel = { projectId: project.projectId, note: '' }; render(); };
      actions.append(ask);
    }
    card.append(actions);
    if (restorePanel?.projectId === project.projectId && !care.restore) card.append(restoreQuestion(project));
    return card;
  }

  /**
   * The question before a restore is asked for: a request to the team, never
   * a restore from this click — putting a copy back replaces what the site
   * holds now, orders included, so which copy is agreed with the merchant.
   */
  function restoreQuestion(project) {
    const box = el('form', 'srv-panel site-care-restore');
    box.append(el('p', '', `نرسل طلبك إلى فريقنا ليستعيد بيانات «${project.name}» من نسخةٍ محفوظة. لا يتغيّر شيءٌ في موقعك قبل أن يتواصل معك الفريق ويتّفق معك على النسخة، لأنّ الاستعادة تستبدل ما فيه الآن — طلباتٍ وعملاء.`));
    const note = el('textarea');
    note.rows = 3;
    note.maxLength = 500;
    note.placeholder = 'ما الذي فقدته أو تغيّر؟ ومنذ متى تقريبًا؟ (اختياريّ)';
    note.value = restorePanel.note;
    note.oninput = () => { restorePanel = { ...restorePanel, note: note.value }; };
    const cancel = control('تراجع', 'bordered');
    cancel.onclick = () => { restorePanel = undefined; render(); };
    const send = control('أرسل الطلب إلى الفريق', 'primary');
    send.type = 'submit';
    send.disabled = busy;
    box.append(note, footer([cancel, send]));
    box.onsubmit = async (event) => {
      event.preventDefault();
      const answer = await request(`/api/projects/${encodeURIComponent(project.projectId)}/recovery`, {
        method: 'POST',
        body: { note: optionalText(note.value.trim()) ?? undefined },
      });
      if (!answer) return;
      restorePanel = undefined;
      options.toast('وصل طلبك إلى فريقنا — يتواصل معك قبل أيّ تغييرٍ في موقعك.', 7000);
      await options.refreshProjects?.().catch(() => undefined);
      render();
    };
    return box;
  }

  function hostingView() {
    const main = el('main', 'infra-main');
    main.append(webhookReviews.render('owner'));
    main.append(publicationReviews.render('owner'));
    main.append(topBar('مواقعك'));
    const projects = options.getProjects();
    // Not read yet is not none: «لا توجد مشاريع» was said to an owner whose sites had not arrived (review, 2026-10-01).
    if (projects.length === 0 && options.projectsLoaded?.() === false) {
      main.append(el('div', 'infra-loading', 'جارٍ تحميل مواقعك…'));
      options.refreshProjects?.().then(() => {
        render();
      }, () => undefined);
    } else if (projects.length === 0) {
      main.append(empty('لا توجد مشاريع.'));
    } else {
      const list = el('div', 'site-care-list');
      // Published first: they are the ones with visitors to lose.
      for (const project of [...projects].toSorted((a, b) => (b.publishedAt ? 1 : 0) - (a.publishedAt ? 1 : 0))) {
        list.append(siteCareCard(project));
      }
      main.append(list);
    }
    // Not offered here, not mentioned: «MySQL المُدار غير مفعّل في هذه البيئة» was the operator's sentence on a merchant's screen.
    if (databaseView?.enabled === true) {
      main.append(topBar('قواعد البيانات'));
      main.append(databaseTable(databaseView?.databases));
    }
    return main;
  }


  // ── private servers ─────────────────────────────────────────────────────

  const PHASE = {
    'awaiting-payment': ['بانتظار الدفع', 'due'],
    preparing: ['يُجهَّز', 'reconciling'],
    running: ['يعمل', 'active'],
    stopped: ['متوقّف', 'due'],
    attention: ['نتابعه', 'failed'],
    ended: ['انتهى', 'expired'],
  };
  const DAY = 24 * 60 * 60 * 1000;

  const nf = new Intl.NumberFormat(UI_LOCALE);
  const usd = (value) => options.money(value);

  /**
   * While anything is being made, ask again every few seconds — and only
   * then. A page that polls for ever is load the platform pays for; a page
   * that never polls leaves the customer refreshing to see their machine.
   */
  function watchServers() {
    const moving = Boolean((serverView?.servers ?? []).some((server) =>
      server.phase === 'preparing' || server.phase === 'awaiting-payment'))
      // A site travelling between servers, or going up on one, is followed too.
      || Boolean((serverView?.managed ?? []).some((server) => (server.sites ?? []).some((site) => Boolean(site.moving) || site.stage === 'publishing')));
    if (moving && serverPoll === undefined) {
      const generation = accountGeneration;
      serverPoll = pollEvery(async () => {
        const refresh = refreshGeneration;
        const next = await options.api('/api/servers').catch(() => undefined);
        if (!next || generation !== accountGeneration || refresh !== refreshGeneration) return;
        const was = new Map((serverView?.servers ?? []).map((server) => [server.id, server.phase]));
        serverView = next;
        for (const server of next.servers ?? []) {
          if (was.get(server.id) === 'preparing' && server.phase === 'running') {
            options.toast(`خادمك «${server.name}» جاهز.`, 6000);
          }
        }
        if (!busy && tab === 'servers' && !ensure().classList.contains('hidden')) render();
        watchServers();
      }, 5000);
    } else if (!moving && serverPoll !== undefined) {
      clearInterval(serverPoll);
      serverPoll = undefined;
    }
  }

  function planOf(planId) {
    return serverView?.catalog?.plans?.find((plan) => plan.id === planId);
  }

  /** How long a server takes, in the platform's one sentence — see `SERVER_SETUP`. */
  function setupSaid() {
    return serverView?.catalog?.setup?.said ?? 'عادةً خلال ساعة';
  }

  function specs(plan) {
    if (!plan) return '';
    return `${nf.format(plan.cpuCores)} أنوية · ${nf.format(plan.ramGb)} ج.ب ذاكرة · ${nf.format(plan.diskGb)} ج.ب ${plan.diskType}`;
  }

  function copyButton(value, label = 'نسخ') {
    const button = control(label, 'bordered infra-copy');
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(value);
        button.textContent = 'نُسخ ✓';
        setTimeout(() => { button.textContent = label; }, 1500);
      } catch {
        options.toast('تعذّر النسخ — انسخه يدويًّا.');
      }
    };
    return button;
  }

  function serversView() {
    const main = el('main', 'infra-main infra-servers');
    const orderable = serverView?.orderable === true;
    const servers = serverView?.servers ?? [];
    const order = control('اطلب خادمًا', 'primary');
    order.disabled = busy;
    order.onclick = () => { serverWizard = newWizard(); render(); };
    main.append(topBar('خوادمي', orderable && !serverWizard && servers.length > 0 ? order : undefined));

    if (serverWizard) {
      main.append(wizardPanel());
      return main;
    }
    const managed = serverView?.managed ?? [];
    if (managed.length > 0) main.append(siteServers(managed));
    if (servers.length === 0) {
      const intro = el('section', 'srv-intro');
      // The platform's one story (`SERVER_STORY`): a root server is its own product, apart from a site's managed server.
      const story = serverView?.catalog?.story?.root;
      intro.append(el('h4', '', story?.title ?? 'خادمٌ بصلاحيّاتٍ كاملة'));
      if (story?.lead) intro.append(el('p', '', story.lead));
      if (orderable) {
        const first = control('اطلب خادمك الأوّل', 'primary');
        first.onclick = () => { serverWizard = newWizard(); render(); };
        intro.append(first);
      } else {
        intro.append(el('p', 'srv-muted', serverView?.closedBecause ?? 'الخوادم الخاصّة غير متاحة الآن.'));
      }
      main.append(intro);
      return main;
    }
    const list = el('div', 'srv-list');
    for (const server of servers) list.append(serverCard(server));
    main.append(list);
    if (!orderable && serverView?.closedBecause) main.append(el('p', 'srv-muted', serverView.closedBecause));
    return main;
  }

  function newWizard() {
    const catalog = serverView?.catalog ?? {};
    const recommended = (catalog.plans ?? []).find((plan) => plan.recommended) ?? catalog.plans?.[0];
    const image = (catalog.images ?? []).find((item) => item.recommended) ?? catalog.images?.[0];
    return {
      step: 1,
      planId: recommended?.id,
      term: 'month',
      region: catalog.regions?.[0]?.id,
      image: image?.id,
      name: `خادمي ${nf.format((serverView?.servers?.length ?? 0) + 1)}`,
      sshKey: '',
      code: '',
      quote: undefined,
    };
  }

  function steps(current) {
    const bar = el('ol', 'srv-steps');
    ['الحجم', 'التفاصيل', 'المراجعة والدفع'].forEach((label, index) => {
      const item = el('li', index + 1 === current ? 'on' : index + 1 < current ? 'done' : '');
      item.append(el('span', 'srv-step-n', nf.format(index + 1)), el('span', '', label));
      bar.append(item);
    });
    return bar;
  }

  function wizardPanel() {
    const panel = el('section', 'srv-wizard');
    panel.append(steps(serverWizard.step));
    const cancel = control('إلغاء', 'bordered');
    cancel.onclick = () => { serverWizard = undefined; render(); };
    if (serverWizard.step === 1) panel.append(stepSize(), footer([cancel]));
    else if (serverWizard.step === 2) panel.append(stepDetails());
    else panel.append(stepReview());
    return panel;
  }

  function footer(buttons) {
    const bar = el('div', 'srv-footer');
    bar.append(...buttons);
    return bar;
  }

  function stepSize() {
    const wrap = el('div', 'srv-tiers');
    const groups = [
      ['economy', 'اقتصاديّة', 'لبداية أيّ مشروعٍ بأقلّ كلفة.'],
      ['advanced', 'متقدّمة', 'للأحمال الكبيرة، والشركات، والخدمات المتعدّدة.'],
    ];
    for (const [tier, title, lead] of groups) {
      const plans = (serverView?.catalog?.plans ?? []).filter((plan) => (plan.tier ?? 'economy') === tier);
      if (plans.length === 0) continue;
      const head = el('div', 'srv-tier-head');
      head.append(el('h4', '', title), el('p', '', lead));
      wrap.append(head, planGrid(plans));
    }
    return wrap;
  }

  function planGrid(list) {
    const grid = el('div', 'srv-plans');
    list.forEach((plan) => {
      const card = el('button', `srv-plan${plan.id === serverWizard.planId ? ' on' : ''}`);
      card.type = 'button';
      if (plan.recommended) card.append(el('span', 'srv-badge', 'الأنسب للبدء'));
      const price = el('div', 'srv-price');
      price.append(el('strong', '', usd(plan.prices.month)), el('span', '', ' / شهريًّا'));
      const list = el('ul', 'srv-specs');
      for (const line of [
        `${nf.format(plan.cpuCores)} أنوية معالج`,
        `${nf.format(plan.ramGb)} ج.ب ذاكرة`,
        `${nf.format(plan.diskGb)} ج.ب ${plan.diskType}`,
        `منفذ ${nf.format(plan.portMbit)} م.ب/ث`,
      ]) list.append(el('li', '', line));
      card.append(el('b', 'srv-plan-name', plan.name), price, list, el('p', 'srv-suits', plan.suits));
      card.onclick = () => {
        serverWizard = { ...serverWizard, planId: plan.id, step: 2, quote: undefined };
        render();
      };
      grid.append(card);
    });
    return grid;
  }

  function choice(name, entries, value, onPick) {
    const group = el('div', 'srv-choice');
    group.setAttribute('role', 'radiogroup');
    entries.forEach((entry) => {
      const option = el('label', `srv-option${entry.id === value ? ' on' : ''}`);
      const input = el('input');
      input.type = 'radio';
      input.name = name;
      input.value = entry.id;
      input.checked = entry.id === value;
      input.onchange = () => onPick(entry.id);
      const text = el('span', 'srv-option-text');
      text.append(el('b', '', entry.label));
      if (entry.hint) text.append(el('small', '', entry.hint));
      option.append(input, text);
      group.append(option);
    });
    return group;
  }

  function field(label, control_) {
    const wrap = el('label', 'srv-field');
    wrap.append(el('span', 'srv-label', label), control_);
    return wrap;
  }

  function stepDetails() {
    const wrap = el('div', 'srv-details');
    const plan = planOf(serverWizard.planId);
    const catalog = serverView?.catalog ?? {};
    const summary = el('p', 'srv-picked');
    summary.append(el('b', '', `الحجم: ${plan?.name ?? ''}`), el('span', '', ` — ${specs(plan)}`));
    const change = control('غيّر', 'bordered');
    change.onclick = () => { serverWizard = { ...serverWizard, step: 1 }; render(); };
    summary.append(change);
    wrap.append(summary);

    const terms = (catalog.terms ?? []).map((term) => {
      const total = plan?.prices?.[term.id];
      const save = term.discount > 0 ? ` · وفّر ${nf.format(Math.round(term.discount * 100))}٪` : '';
      return { id: term.id, label: `${term.label} — ${usd(total)}`, hint: term.months > 1 ? `يعادل ${usd(total / term.months)} شهريًّا${save}` : 'تجدّده كلّ شهر' };
    });
    wrap.append(field('المدّة', choice('srv-term', terms, serverWizard.term, (id) => {
      serverWizard = { ...serverWizard, term: id, quote: undefined };
      render();
    })));

    const regions = catalog.regions ?? [];
    if (regions.length > 1) {
      wrap.append(field('الموقع', choice('srv-region', regions, serverWizard.region, (id) => {
        serverWizard = { ...serverWizard, region: id };
        render();
      })));
    } else if (regions.length === 1) {
      wrap.append(field('الموقع', el('p', 'srv-fixed', `${regions[0].label} — ${regions[0].hint}`)));
    }

    const os = el('select');
    for (const image of catalog.images ?? []) {
      const option = el('option', '', image.recommended ? `${image.label} (موصى به)` : image.label);
      option.value = image.id;
      option.selected = image.id === serverWizard.image;
      os.append(option);
    }
    os.onchange = () => { serverWizard = { ...serverWizard, image: os.value }; };
    wrap.append(field('نظام التشغيل', os));

    const name = el('input');
    name.value = serverWizard.name;
    name.maxLength = 60;
    name.oninput = () => { serverWizard = { ...serverWizard, name: name.value }; };
    wrap.append(field('اسم الخادم (لك وحدك)', name));

    const advanced = el('details', 'srv-advanced');
    advanced.open = serverWizard.sshKey !== '';
    advanced.append(el('summary', '', 'متقدّم: أضف مفتاح SSH (اختياريّ)'));
    const key = el('textarea');
    key.rows = 3;
    key.dir = 'ltr';
    key.placeholder = 'ssh-ed25519 AAAA… you@laptop';
    key.value = serverWizard.sshKey;
    key.oninput = () => { serverWizard = { ...serverWizard, sshKey: key.value }; };
    advanced.append(key, el('small', 'srv-muted', 'المفتاح العامّ فقط (الملف المنتهي بـ .pub). تبقى كلمة مرور root متاحةً لك في كلّ الأحوال.'));
    wrap.append(advanced);

    const back = control('رجوع', 'bordered');
    back.onclick = () => { serverWizard = { ...serverWizard, step: 1 }; render(); };
    const next = control('التالي: المراجعة', 'primary');
    next.onclick = () => {
      const trimmed = serverWizard.name.trim();
      if (trimmed.length < 2) {
        options.toast('اكتب اسمًا للخادم من حرفين على الأقلّ.');
        return;
      }
      serverWizard = { ...serverWizard, name: trimmed, step: 3, quote: undefined };
      render();
      void priceWizard();
    };
    wrap.append(footer([back, next]));
    return wrap;
  }

  let quoteTimer;
  async function priceWizard() {
    const wizard = serverWizard;
    if (!wizard) return;
    const query = new URLSearchParams({ planId: wizard.planId, term: wizard.term, code: wizard.code.trim() });
    const current = sameAccount();
    const answer = await options.api(`/api/servers/quote?${query}`).catch((error) => ({ ok: false, message: error.message }));
    // An answer for a code or term the customer has since changed is stale — and one for another account is not theirs.
    if (!current() || serverWizard === undefined || serverWizard.code !== wizard.code || serverWizard.term !== wizard.term) return;
    serverWizard = { ...serverWizard, quote: answer };
    render();
  }

  function stepReview() {
    const wrap = el('div', 'srv-review');
    const wizard = serverWizard;
    const plan = planOf(wizard.planId);
    const catalog = serverView?.catalog ?? {};
    const term = (catalog.terms ?? []).find((item) => item.id === wizard.term);
    const region = (catalog.regions ?? []).find((item) => item.id === wizard.region);
    const image = (catalog.images ?? []).find((item) => item.id === wizard.image);
    const rows = [
      ['الحجم', `${plan?.name ?? ''} — ${specs(plan)}`],
      ['المدّة', term?.label ?? ''],
      ['الموقع', region?.label ?? ''],
      ['النظام', image?.label ?? ''],
      ['الاسم', wizard.name],
      ['الدخول', wizard.sshKey.trim() ? 'كلمة مرور root تُنشأ لك + مفتاح SSH الذي أضفته' : 'كلمة مرور root قويّة تُنشأ لك وتظهر هنا حين يجهز'],
    ];
    const table = el('dl', 'srv-summary');
    for (const [label, value] of rows) table.append(el('dt', '', label), el('dd', '', value));
    wrap.append(table);

    const coupon = el('div', 'srv-coupon');
    const code = el('input');
    code.placeholder = 'كود خصم (اختياريّ)';
    code.value = wizard.code;
    code.autocomplete = 'off';
    code.style.textTransform = 'uppercase';
    code.oninput = () => {
      serverWizard = { ...serverWizard, code: code.value };
      clearTimeout(quoteTimer);
      quoteTimer = setTimeout(() => void priceWizard(), 450);
    };
    coupon.append(code);
    wrap.append(coupon);

    const quoteAnswer = wizard.quote;
    const total = el('div', 'srv-total');
    if (quoteAnswer?.ok) {
      if (quoteAnswer.payable < quoteAnswer.listed) {
        total.append(el('s', 'srv-muted', usd(quoteAnswer.listed)), el('span', 'srv-label', quoteAnswer.label ?? ''));
      }
      total.append(el('strong', '', quoteAnswer.payable === 0 ? 'مجّانًا بالكود' : usd(quoteAnswer.payable)));
    } else if (quoteAnswer && quoteAnswer.ok === false) {
      total.append(el('span', 'srv-error', quoteAnswer.message ?? 'تعذّر حساب السعر'));
    } else {
      total.append(el('span', 'srv-muted', 'يُحسب السعر…'));
    }
    wrap.append(total);

    const timing = el('div', 'srv-timing');
    timing.append(
      el('b', '', 'متى يجهز؟'),
      el('p', '', `يُجهَّز بعد الدفع ${setupSaid()}. تتابع التقدّم هنا، `
        + 'ونرسل لك بريدًا فور جاهزيّته — يمكنك إغلاق الصفحة. ولا تبدأ مدّتك المدفوعة إلّا حين يعمل.'),
    );
    wrap.append(timing);
    wrap.append(el('p', 'srv-fine',
      'بلا رسوم إعداد. يُجدَّد يدويًّا، وآخر موعدٍ للتجديد قبل نهاية المدّة بثلاثة أيّام؛ '
      + 'إن لم يُجدَّد يُحذف الخادم وبياناته في نهاية مدّته. الخادم لا يُستردّ ثمنه بعد إنشائه.'));
    const legal = el('p', 'srv-fine');
    const refund = el('a', '', 'سياسة الاسترداد');
    refund.href = '/refund';
    refund.target = '_blank';
    refund.rel = 'noopener';
    const terms = el('a', '', 'شروط الاستخدام');
    terms.href = '/terms';
    terms.target = '_blank';
    terms.rel = 'noopener';
    legal.append('بالدفع توافق على ', terms, ' و', refund, '.');
    wrap.append(legal);

    const back = control('رجوع', 'bordered');
    back.onclick = () => { serverWizard = { ...serverWizard, step: 2 }; render(); };
    const free = quoteAnswer?.ok && quoteAnswer.payable === 0;
    const pay = payButton(free ? 'أنشئ الخادم' : 'ادفع وأنشئ الخادم', busy);
    pay.disabled = busy || !quoteAnswer?.ok;
    pay.onclick = () => void checkoutServer();
    wrap.append(footer([back, pay]));
    return wrap;
  }

  async function checkoutServer() {
    const wizard = serverWizard;
    const choice = {
      planId: wizard.planId,
      term: wizard.term,
      region: wizard.region,
      image: wizard.image,
      name: wizard.name,
      sshKey: optionalText(wizard.sshKey.trim()) ?? undefined,
      code: optionalText(wizard.code.trim()) ?? undefined,
    };
    // The same choice pressed twice is one order and one page (`purchaseIdFor`).
    const answer = await request('/api/servers/checkout', {
      method: 'POST',
      body: { ...choice, checkoutKey: checkoutKeyFor(choice) },
    });
    if (!answer) return;
    // Kept across the hand-off: Back from the payment page and a second press,
    // or a second tab, must reach the SAME open checkout, not mint another
    // invoice. The server reuses a key only while its checkout is open, so the
    // key is spent only when an answer comes back finished.
    if (answer.state !== 'created') forgetCheckoutKey(choice);
    if (answer.payUrl) {
      localStorage.setItem('nobel.pending-payment', JSON.stringify({
        purchaseId: answer.purchaseId,
        serverId: answer.serverId,
        kind: 'server',
        createdAt: Date.now(),
      }));
      leaving = true;
      render();
      window.location.href = answer.payUrl;
      return;
    }
    serverWizard = undefined;
    options.toast(`بدأ تجهيز خادمك — ${setupSaid()}، ونراسلك حين يجهز.`, 7000);
    await refresh();
    render();
  }

  /** «يتّسع لـ… آخر» in Arabic's own counting. */
  function othersSaid(count) {
    const n = nf.format(count);
    if (count === 1) return 'لموقعٍ آخر';
    if (count === 2) return 'لموقعين آخرين';
    return count <= 10 ? `لـ${n} مواقع أخرى` : `لـ${n} موقعًا آخر`;
  }

  const SITE_STATE = {
    live: ['يعمل', 'live'],
    publishing: ['يُنشر الآن', 'reconciling'],
    ready: ['غير منشور', ''],
    attention: ['يحتاج متابعة', 'failed'],
    down: ['يحتاج متابعة', 'failed'],
  };
  const HOST_STATE = {
    open: ['يعمل', 'active'],
    preparing: ['يُجهَّز', 'reconciling'],
    ending: ['ينتهي', 'due'],
    down: ['لا يُجيب', 'failed'],
  };

  /**
   * The servers the merchant's sites stand on: how full each is, and which
   * sites are on it. Never root and never an address — the platform runs
   * these for them.
   */
  function siteServers(managed) {
    const section = el('section', 'srv-sites');
    section.append(el('h4', 'srv-sites-head', 'خوادم مواقعك'));
    const list = el('div', 'srv-list');
    managed.forEach((server) => {
      const card = el('article', 'srv-card srv-site-server');
      const head = el('header', 'srv-card-head');
      const title = el('div', 'srv-card-title');
      title.append(el('b', '', `خادم «${server.name}»`), el('small', '', planOf(server.planId)?.name ?? ''));
      const [label, tone] = HOST_STATE[server.state] ?? [server.state, ''];
      head.append(title, el('span', `infra-state state-${tone}`, label));
      card.append(head);
      card.append(renewalLine(server));
      const used = Math.round(Math.min(1, Math.max(0, server.usage ?? 0)) * 100);
      const left = server.left?.standard ?? 0;
      const room = el('div', 'srv-room');
      const track = el('div', 'srv-room-track');
      track.setAttribute('role', 'progressbar');
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', '100');
      track.setAttribute('aria-valuenow', String(used));
      const fill = el('span', 'srv-room-fill');
      fill.style.width = `${String(used)}%`;
      track.append(fill);
      room.append(track, el('small', '', `مستخدَم ${nf.format(used)}٪ · ${left > 0 ? `يتّسع ${othersSaid(left)}` : 'ممتلئ'}`));
      card.append(room);
      const rows = el('div', 'srv-site-rows');
      (server.sites ?? []).forEach((site) => {
        const row = el('div', 'srv-site-row');
        // «live» is the server's word; the site's own reading comes first when there is one (`siteHealth.ts`).
        const health = site.stage === 'live' && !site.moving ? siteHealthSaid(site.health) : undefined;
        const [state, stateTone] = site.moving ? ['يُنقل', 'reconciling']
          : health ? [health.label, health.tone === 'ok' ? 'live' : health.tone === 'bad' ? 'failed' : health.tone === 'wait' ? 'pending' : 'due']
            : SITE_STATE[site.stage] ?? ['', ''];
        const actions = el('div', 'srv-site-actions');
        const open = control('فتح');
        open.onclick = () => { close(); options.openProject(site.projectId, site.name); };
        // Nothing is moved that is already moving or still going up.
        const settled = !site.moving && site.stage !== 'publishing';
        const move = control('نقل إلى خادمٍ آخر');
        // Only a site already delivered there has data to carry to another server.
        move.disabled = busy || !settled || site.delivered !== true;
        move.onclick = () => { sitePanel = { projectId: site.projectId, kind: 'move' }; render(); };
        const remove = control('إزالة من الخادم');
        remove.disabled = busy || !settled;
        remove.onclick = () => { sitePanel = { projectId: site.projectId, kind: 'remove' }; render(); };
        // Only the rooms its server can give it now; none, and the button says nothing is possible.
        const grow = control('تكبير المساحة');
        grow.disabled = busy || !settled || (site.grow ?? []).length === 0;
        grow.onclick = () => { sitePanel = { projectId: site.projectId, kind: 'grow' }; render(); };
        actions.append(open, grow, move, remove);
        row.append(el('b', '', site.name), state ? el('span', `infra-state state-${stateTone}`, state) : el('span'), actions);
        rows.append(row);
        if (sitePanel?.projectId === site.projectId) rows.append(sitePanelView(server, site, managed));
      });
      if ((server.sites ?? []).length === 0) {
        // Offered only where it can be done: an ending server takes no new site.
        rows.append(el('p', 'srv-note', server.state === 'open' ? 'لا مواقع عليه الآن — انشر أيّ موقعٍ عليه من «نشر».' : 'لا مواقع عليه الآن.'));
      }
      card.append(rows);
      if (server.endsAt) {
        card.append(el('p', 'srv-ending', `${server.endReason === 'lapsed' ? 'لم يُجدَّد في موعده — ' : ''}ينتهي في ${date(server.endsAt)} — لا يُضاف إليه موقعٌ جديد، وتتوقّف مواقعه معه.`));
      }
      if (server.heldPayment !== undefined) card.append(el('p', 'srv-ending srv-held', heldSaid(server)));
      if (server.renewable) {
        const bar = el('div', 'srv-actions');
        const renew = control('جدّد الخادم', renewLeft(server) < 7 * DAY ? 'primary' : 'bordered');
        renew.disabled = busy;
        renew.onclick = () => { serverPanel = { id: server.id, kind: 'renew', term: 'month', code: '' }; render(); void priceRenewal(server); };
        bar.append(renew);
        card.append(bar);
      }
      if (serverPanel?.id === server.id && serverPanel.kind === 'renew') card.append(serverPanelView(server));
      list.append(card);
    });
    section.append(list);
    return section;
  }

  /** Time left to renew a server: its deadline, or its end when there is no deadline. */
  function renewLeft(server) {
    return (server.renewBy ?? server.paidThrough ?? Infinity) - Date.now();
  }

  /**
   * A site server's paid time, said plainly: until when, the last day to
   * renew, and a badge when that day is near or gone. ⚠️ The card said
   * «مدفوعٌ حتّى» in small type and nothing else — no deadline, no «جدّد» —
   * while a missed deadline deletes the server with every site on it (audit,
   * 2026-09-30).
   */
  function renewalLine(server) {
    const line = el('div', 'srv-facts srv-renewal');
    if (server.paidThrough) line.append(el('span', '', `مدفوعٌ حتّى ${date(server.paidThrough)}`));
    // No deadline over an end already set, nor over a renewal already paid: its lapse waits on that payment.
    if (server.renewBy && !server.endsAt && server.heldPayment === undefined) {
      const remaining = renewLeft(server);
      line.append(el('span', remaining < 7 * DAY ? 'srv-warn' : '', `آخر موعدٍ للتجديد ${date(server.renewBy)}`));
      if (remaining <= 0) line.append(el('span', 'infra-state state-failed', 'فات موعد التجديد'));
      else if (remaining < 2 * DAY) line.append(el('span', 'infra-state state-urgent', 'تجديد عاجل'));
      else if (remaining < 7 * DAY) line.append(el('span', 'infra-state state-due', 'اقترب التجديد'));
    }
    return line;
  }

  /** After a site moved or left: the list as it is now, and followed while anything travels. */
  async function refreshManaged() {
    const generation = accountGeneration;
    const account = options.accountEmail?.();
    const next = await options.api('/api/servers').catch(() => undefined);
    if (generation !== accountGeneration || account !== options.accountEmail?.()) return;
    if (next) serverView = next;
    render();
    watchServers();
  }

  /** Whether a site in this room fits on that server now. */
  function roomFor(server, seat) {
    if (server.state !== 'open') return false;
    return seat === 'whole' ? (server.sites ?? []).length === 0 : (server.left?.[seat] ?? 0) > 0;
  }

  /**
   * The question before a site leaves its server: said plainly, with what
   * happens to its visitors and its data, and answered with one press.
   */
  function sitePanelView(server, site, managed) {
    const box = el('div', `srv-panel${sitePanel.kind === 'remove' ? ' srv-panel-danger' : ''}`);
    const cancel = control('تراجع', 'bordered');
    cancel.onclick = () => { sitePanel = undefined; render(); };
    if (sitePanel.kind === 'remove') {
      box.append(el('p', '', `يعود «${site.name}» إلى الاستضافة المجّانيّة مع بياناته، ويتحرّر مكانه على الخادم. يتوقّف عن الزوّار حتّى تنشره من جديد من «نشر».`));
      const go = control('أزِله من الخادم', 'primary srv-danger-fill');
      go.disabled = busy;
      go.onclick = async () => {
        const answer = await request(`/api/projects/${encodeURIComponent(site.projectId)}/unseat`, { method: 'POST', body: {} });
        if (!answer) return;
        sitePanel = undefined;
        options.toast(answer.state === 'released'
          ? `أُزيل «${site.name}» من الخادم.`
          : `نعيد «${site.name}» إلى الاستضافة المجّانيّة مع بياناته — يستغرق دقائق.`, 6000);
        await refreshManaged();
      };
      box.append(footer([cancel, go]));
      return box;
    }
    if (sitePanel.kind === 'grow') {
      const labels = { larger: 'أكبر', largest: 'الأكبر' };
      box.append(el('p', '', `تكبر مساحة «${site.name}» على خادمه وهو يعمل، ولا تصغر بعدها.`));
      const choices = el('div', 'srv-move-targets');
      (site.grow ?? []).forEach((size) => {
        const room = serverView?.catalog?.sizes?.find((item) => item.id === size);
        const go = control(`إلى «${labels[size] ?? size}»${room ? ` · ${String(room.memoryGb)} ج.ب ذاكرة · ${String(room.diskGb)} ج.ب مساحة` : ''}`, 'primary');
        go.disabled = busy;
        go.onclick = async () => {
          const answer = await request(`/api/projects/${encodeURIComponent(site.projectId)}/grow`, { method: 'POST', body: { seat: size } });
          if (!answer) return;
          sitePanel = undefined;
          options.toast(`كبرت مساحة «${site.name}».`, 6000);
          await refreshManaged();
        };
        choices.append(go);
      });
      box.append(choices, footer([cancel]));
      return box;
    }
    const targets = managed.filter((other) => other.id !== server.id && roomFor(other, site.seat));
    if (targets.length === 0) {
      box.append(el('p', '', 'لا خادم آخر فيه مكانٌ لهذا الموقع. اطلب خادمًا جديدًا من «نشر»، أو أفرغ مكانًا على أحد خوادمك.'));
      box.append(footer([cancel]));
      return box;
    }
    box.append(el('p', '', `ينتقل «${site.name}» مع بياناته، ويتوقّف دقائق أثناء النقل فقط. تبقى نسخته القديمة أسبوعًا طريقًا للعودة.`));
    const choices = el('div', 'srv-move-targets');
    targets.forEach((target) => {
      const go = control(`إلى خادم «${target.name}»`, 'primary');
      go.disabled = busy;
      go.onclick = async () => {
        const answer = await request(`/api/projects/${encodeURIComponent(site.projectId)}/reseat`, { method: 'POST', body: { serverId: target.id } });
        if (!answer) return;
        sitePanel = undefined;
        options.toast(`ننقل «${site.name}» إلى خادم «${target.name}» — يستغرق دقائق، ونراسلك حين يعمل.`, 6000);
        await refreshManaged();
      };
      choices.append(go);
    });
    box.append(choices, footer([cancel]));
    return box;
  }

  /**
   * Money for this server that is here and not applied: what happens to it,
   * and that nothing more is owed. ⚠️ Its card said «بانتظار الدفع», or
   * «آخر موعدٍ للتجديد» over a «جدّد» button — a second payment for the same
   * term (review, 2026-09-26). A server that ran is held over a renewal.
   */
  function heldSaid(server) {
    const renewal = server.paidThrough !== undefined;
    if (server.heldPayment === 'review') {
      return renewal
        ? 'وصلتنا دفعة تجديدك ولم تتطابق قيمتها مع طلبك، فأوقفناها حتّى يراجعها فريقنا: نُكمل التجديد أو نعيد إليك المبلغ كاملًا. لن نوقف خادمك ما دامت المراجعة جارية — لا تدفع مرّةً أخرى.'
        : 'وصلتنا دفعتك ولم تتطابق قيمتها مع طلبك، فأوقفنا تجهيز الخادم حتّى يراجعها فريقنا: نُكمله لك أو نعيد إليك المبلغ كاملًا. لا تدفع مرّةً أخرى.';
    }
    return renewal
      ? 'وصلتنا دفعة تجديدك ونُكمل تطبيقها — لن نوقف خادمك قبل ذلك، ولا تدفع مرّةً أخرى.'
      : 'وصلتنا دفعتك ونُكمل بدء تجهيز خادمك — لا تدفع مرّةً أخرى.';
  }

  function serverCard(server) {
    const card = el('article', `srv-card phase-${server.phase}`);
    const head = el('header', 'srv-card-head');
    const held = server.heldPayment !== undefined;
    // «بانتظار الدفع» is false over money that arrived: said by what happens to it.
    const [label, tone] = held && server.phase === 'awaiting-payment'
      ? (server.heldPayment === 'review' ? ['نراجع دفعتك', 'payment-review'] : ['تمّ الدفع · نُكمله', 'reconciling'])
      : PHASE[server.phase] ?? [server.phase, ''];
    const title = el('div', 'srv-card-title');
    title.append(el('b', '', server.name), el('small', '', specs(planOf(server.planId))));
    head.append(title, el('span', `infra-state state-${tone}`, label));
    card.append(head);
    if (held) card.append(el('p', 'srv-ending srv-held', heldSaid(server)));

    if (!held && (server.phase === 'preparing' || server.phase === 'awaiting-payment')) {
      const track = el('ol', 'srv-progress');
      const paid = server.phase === 'preparing';
      for (const [text, state] of [
        // Never «paid» before it is.
        [paid ? 'تمّ الدفع' : 'بانتظار إتمام الدفع', paid ? 'done' : 'on'],
        ['تجهيز الخادم', paid ? 'on' : ''],
        ['جاهز', ''],
      ]) track.append(el('li', state, text));
      card.append(track);
    }
    if (server.note && server.phase !== 'running' && server.phase !== 'stopped' && !(held && server.phase === 'awaiting-payment')) {
      card.append(el('p', 'srv-note', server.note));
    }

    if (server.phase === 'running' || server.phase === 'stopped') {
      const access = el('div', 'srv-access');
      if (server.ipv4) {
        const ip = el('div', 'srv-line');
        ip.append(el('span', 'srv-label', 'العنوان'), el('code', '', server.ipv4), copyButton(server.ipv4));
        const ssh = el('div', 'srv-line');
        const command = `ssh root@${server.ipv4}`;
        ssh.append(el('span', 'srv-label', 'الدخول'), el('code', '', command), copyButton(command));
        access.append(ip, ssh);
      }
      card.append(access);

      const facts = el('div', 'srv-facts');
      if (server.paidThrough) facts.append(el('span', '', `مدفوعٌ حتّى ${date(server.paidThrough)}`));
      // No deadline over a renewal already paid: its lapse waits on that payment.
      if (server.renewBy && !server.endsAt && !held) {
        const left = server.renewBy - Date.now();
        facts.append(el('span', left < 7 * DAY ? 'srv-warn' : '', `آخر موعدٍ للتجديد ${date(server.renewBy)}`));
      }
      card.append(facts);
      if (server.endsAt) {
        card.append(el('p', 'srv-ending', `${server.endReason === 'lapsed' ? 'لم يُجدَّد في موعده' : 'أوقفت التجديد'} — يعمل حتّى ${date(server.endsAt)} ثمّ يُحذف مع كلّ بياناته.`));
      }
      card.append(serverButtons(server));
      if (serverPanel?.id === server.id) card.append(serverPanelView(server));
    }
    return card;
  }

  function serverButtons(server) {
    const bar = el('div', 'srv-actions');
    const open = (kind) => () => { serverPanel = { id: server.id, kind }; render(); };
    const credentials = control('بيانات الدخول', 'primary');
    credentials.disabled = busy || !server.accessReady;
    credentials.onclick = () => {
      open('password-for-access')();
    };
    bar.append(credentials);
    const manage = control('المراقبة والحماية', 'bordered');
    manage.onclick = () => void resources.open('servers', server.id, server.name);
    bar.append(manage);
    if (server.renewable) {
      const renew = control('جدّد', 'bordered');
      renew.onclick = () => { serverPanel = { id: server.id, kind: 'renew', term: 'month', code: '' }; render(); void priceRenewal(server); };
      bar.append(renew);
    }
    if (server.phase === 'running') {
      const restart = control('إعادة تشغيل', 'bordered');
      restart.onclick = open('confirm-restart');
      const stop = control('إيقاف', 'bordered');
      stop.onclick = open('confirm-stop');
      bar.append(restart, stop);
    } else {
      const start = control('تشغيل', 'bordered');
      start.onclick = open('confirm-start');
      bar.append(start);
    }
    const more = el('details', 'srv-more');
    more.append(el('summary', '', 'المزيد'));
    const menu = el('div', 'srv-more-menu');
    const reset = control('كلمة مرور جديدة', 'bordered');
    reset.disabled = !server.accessReady;
    reset.onclick = open('password-for-reset');
    menu.append(reset);
    // Not while a payment for it is held: decided first, then stopped.
    if (!server.endsAt && !server.heldPayment) {
      const stopRenewal = control('إيقاف التجديد', 'bordered srv-danger');
      stopRenewal.onclick = open('confirm-cancel');
      menu.append(stopRenewal);
    }
    more.append(menu);
    bar.append(more);
    return bar;
  }

  async function serverAction(server, action, body = {}) {
    const answer = await request(`/api/servers/${encodeURIComponent(server.id)}/${action}`, { method: 'POST', body });
    if (answer) {
      serverPanel = undefined;
      await refresh();
    }
    render();
    return answer;
  }

  async function revealAccess(server, password) {
    const ticket = secretGeneration;
    const answer = await request(`/api/servers/${encodeURIComponent(server.id)}/access`, {
      method: 'POST',
      body: password === undefined ? {} : { password },
    });
    if (!answer) {
      if (password === undefined) { serverPanel = { id: server.id, kind: 'password-for-access' }; render(); }
      return;
    }
    if (ticket !== secretGeneration || document.hidden || root.classList.contains('hidden')) return;
    serverPanel = { id: server.id, kind: 'credentials', access: answer.access };
    serverView = {
      ...serverView,
      servers: serverView.servers.map((item) => item.id === server.id ? { ...item, accessRevealed: true } : item),
    };
    render();
  }

  async function priceRenewal(server) {
    const panel = serverPanel;
    if (panel?.kind !== 'renew') return;
    const query = new URLSearchParams({ planId: server.planId, term: panel.term, code: panel.code.trim(), renew: '1' });
    const current = sameAccount();
    const answer = await options.api(`/api/servers/quote?${query}`).catch((error) => ({ ok: false, message: error.message }));
    if (!current() || serverPanel?.kind !== 'renew' || serverPanel.id !== server.id) return;
    serverPanel = { ...serverPanel, quote: answer };
    render();
  }

  function passwordForm(server, text, submitLabel, onSubmit) {
    const form = el('form', 'srv-panel');
    form.append(el('p', '', text));
    const input = el('input');
    input.type = 'password';
    input.autocomplete = 'current-password';
    input.placeholder = 'كلمة مرور حسابك في سويها';
    input.required = true;
    const submit = control(submitLabel, 'primary');
    submit.type = 'submit';
    const cancel = control('إلغاء', 'bordered');
    cancel.onclick = () => { serverPanel = undefined; render(); };
    form.append(input, footer([cancel, submit]));
    form.onsubmit = (event) => {
      event.preventDefault();
      if (busy || !input.value) return;
      const value = input.value; input.value = ''; void onSubmit(value);
    };
    setTimeout(() => input.focus(), 0);
    return form;
  }

  function serverPanelView(server) {
    const panel = serverPanel;
    if (panel.kind === 'credentials') {
      const box = el('div', 'srv-panel srv-credentials');
      box.append(el('p', 'srv-strong', 'احفظ هذه البيانات في مدير كلمات المرور الآن. لا نرسلها بالبريد أبدًا، وعرضها مرّةً أخرى يطلب كلمة مرور حسابك.'));
      const rows = [
        ['العنوان', panel.access.host ?? '—'],
        ['المستخدم', panel.access.username],
      ];
      for (const [label, value] of rows) {
        const line = el('div', 'srv-line');
        line.append(el('span', 'srv-label', label), el('code', '', value), copyButton(value));
        box.append(line);
      }
      if (panel.access.password) {
        const line = el('div', 'srv-line');
        const secret = el('code', 'srv-secret', '•'.repeat(16));
        const show = control('إظهار', 'bordered');
        show.onclick = () => {
          const hidden = secret.textContent.startsWith('•');
          secret.textContent = hidden ? panel.access.password : '•'.repeat(16);
          show.textContent = hidden ? 'إخفاء' : 'إظهار';
        };
        line.append(el('span', 'srv-label', 'كلمة المرور'), secret, show, copyButton(panel.access.password));
        box.append(line);
      }
      if (panel.access.sshKey) box.append(el('p', 'srv-muted', 'ومفتاح SSH الذي أضفته مفعّلٌ للدخول أيضًا.'));
      const done = control('حفظتُها', 'primary');
      done.onclick = () => { serverPanel = undefined; render(); };
      box.append(footer([done]));
      return box;
    }
    if (panel.kind === 'password-for-access') {
      return passwordForm(server, 'لحمايتك، عرض بيانات الدخول يحتاج كلمة مرور حسابك في كل مرة.', 'اعرض البيانات',
        (password) => revealAccess(server, password));
    }
    if (panel.kind === 'password-for-reset') {
      return passwordForm(server, 'ستُعيَّن كلمة مرور root جديدة على الخادم وتتوقّف القديمة فورًا. أدخل كلمة مرور حسابك للمتابعة.', 'عيّن كلمة مرور جديدة',
        async (password) => {
          const ticket = secretGeneration;
          const answer = await request(`/api/servers/${encodeURIComponent(server.id)}/reset-password`, { method: 'POST', body: { password } });
          if (answer && ticket === secretGeneration && !document.hidden && !root.classList.contains('hidden')) { serverPanel = { id: server.id, kind: 'credentials', access: answer.access }; render(); }
        });
    }
    if (panel.kind === 'confirm-start') {
      return passwordForm(server, 'أدخل كلمة مرور حسابك لتشغيل الخادم.', 'شغّل الخادم', (password) => serverAction(server, 'start', { password }));
    }
    if (panel.kind === 'confirm-restart') {
      return passwordForm(server, 'يُعاد تشغيل الخادم الآن، وينقطع كلّ ما يعمل عليه دقيقةً أو اثنتين. أدخل كلمة مرور حسابك للمتابعة.', 'أعد التشغيل',
        (password) => serverAction(server, 'restart', { password }));
    }
    if (panel.kind === 'confirm-stop') {
      return passwordForm(server, 'يتوقّف الخادم وكلّ ما عليه حتّى تشغّله مرّةً أخرى. تبقى بياناتك محفوظة، وتستمرّ مدّتك المدفوعة. أدخل كلمة مرور حسابك للمتابعة.', 'أوقف الخادم',
        (password) => serverAction(server, 'stop', { password }));
    }
    if (panel.kind === 'confirm-cancel') {
      return passwordForm(server,
        `يبقى خادمك يعمل حتّى ${date(server.paidThrough)}، ثمّ يُحذف مع كلّ بياناته نهائيًّا. لا يمكن التراجع عن هذا ولا استعادة الخادم بعده. أدخل كلمة مرور حسابك للتأكيد.`,
        'أوقف التجديد', (password) => serverAction(server, 'cancel', { password }));
    }
    if (panel.kind === 'renew') {
      const box = el('div', 'srv-panel');
      const plan = planOf(server.planId);
      const terms = (serverView?.catalog?.terms ?? []).map((term) => ({
        id: term.id,
        label: `${term.label} — ${usd(plan?.prices?.[term.id])}`,
        hint: term.discount > 0 ? `وفّر ${nf.format(Math.round(term.discount * 100))}٪` : undefined,
      }));
      box.append(el('p', '', `تُضاف المدّة إلى نهاية مدّتك الحاليّة (${date(server.paidThrough)}).`));
      box.append(choice(`renew-${server.id}`, terms, panel.term, (id) => {
        serverPanel = { ...serverPanel, term: id, quote: undefined };
        render();
        void priceRenewal(server);
      }));
      const code = el('input');
      code.placeholder = 'كود خصم (اختياريّ)';
      code.value = panel.code;
      code.style.textTransform = 'uppercase';
      code.oninput = () => {
        serverPanel = { ...serverPanel, code: code.value };
        clearTimeout(quoteTimer);
        quoteTimer = setTimeout(() => void priceRenewal(server), 450);
      };
      box.append(code);
      const quoteAnswer = panel.quote;
      const total = el('div', 'srv-total');
      if (quoteAnswer?.ok) total.append(el('strong', '', quoteAnswer.payable === 0 ? 'مجّانًا بالكود' : usd(quoteAnswer.payable)));
      else if (quoteAnswer) total.append(el('span', 'srv-error', quoteAnswer.message ?? 'تعذّر حساب السعر'));
      box.append(total);
      const cancel = control('تراجع', 'bordered');
      cancel.onclick = () => { serverPanel = undefined; render(); };
      const pay = payButton(quoteAnswer?.ok && quoteAnswer.payable === 0 ? 'جدّد' : 'ادفع وجدّد', busy);
      pay.disabled = busy || !quoteAnswer?.ok;
      pay.onclick = async () => {
        const answer = await request(`/api/servers/${encodeURIComponent(server.id)}/renew`, {
          method: 'POST',
          body: { term: serverPanel.term, code: optionalText(serverPanel.code.trim()) ?? undefined },
        });
        if (!answer) return;
        if (answer.payUrl) {
          localStorage.setItem('nobel.pending-payment', JSON.stringify({
            purchaseId: answer.purchaseId, serverId: server.id, kind: 'server', createdAt: Date.now(),
          }));
          leaving = true;
          render();
          window.location.href = answer.payUrl;
          return;
        }
        serverPanel = undefined;
        options.toast('جُدِّد خادمك.');
        await refresh();
        render();
      };
      box.append(footer([cancel, pay]));
      return box;
    }
    return el('div');
  }

  function projectName(projectId) {
    return options.getProjects().find((project) => project.projectId === projectId)?.name ?? projectId;
  }

  function databaseTable(databases) {
    if (!databases?.length) return empty('لا توجد قواعد بيانات في هذا الحساب.');
    const table = el('div', 'infra-server-list');
    for (const database of databases) {
      const row = el('article', 'infra-server-row infra-database-row');
      const identity = el('div', 'infra-name');
      identity.append(el('b', '', projectName(database.projectId)), el('small', '', database.database));
      const facts = el('div', 'infra-server-facts');
      facts.append(statePill(database.state), el('span', '', `${database.engine.toUpperCase()} · ${database.region}`));
      const actions = el('div', 'infra-row-actions');
      row.append(identity, facts, actions);
      if (database.lastError?.message) row.append(el('p', 'infra-server-error', database.lastError.message));
      table.append(row);
    }
    return table;
  }

  function render() {
    const shell = ensure();
    if (shell.classList.contains('hidden')) return;
    shell.replaceChildren(header());
    const body = el('div', 'infra-body');
    body.append(tabs());
    body.append(
      resources.render() ?? (tab === 'domains' ? domainsView()
        : tab === 'hosting' ? hostingView()
          : tab === 'servers' ? serversView()
            : serversView()),
    );
    shell.append(body);
    shell.classList.toggle('is-busy', busy);
  }

  async function open(nextTab = 'domains', context) {
    webhookReviews.reset();
    publicationReviews.reset();
    busy = false;
    accountGeneration += 1;
    clearInterval(serverPoll); serverPoll = undefined;
    clearInterval(progressTimer); progressTimer = undefined;
    const generation = accountGeneration;
    domainView = serverView = databaseView = contactProfile = undefined;
    secretGeneration += 1; resources.close(); serverPanel = undefined;
    tab = nextTab;
    returnContext = context;
    clearInterval(returnTimer);
    quote = undefined;
    domainFlow = undefined;
    const shell = ensure();
    shell.classList.remove('hidden');
    shell.replaceChildren(header(), el('div', 'infra-loading', 'جارٍ تحميل بيانات التشغيل…'));
    try {
      await refresh();
      if (generation !== accountGeneration) return;
      render();
      watchReturnOrder();
    } catch (error) {
      if (generation !== accountGeneration) return;
      options.toast(error.message ?? 'تعذّر فتح إدارة الدومينات والاستضافة.');
      close();
    }
  }

  return { open, close, refresh, redraw: render };
}
