// Native browser modules require the served JavaScript path.
// oxlint-disable-next-line import/extensions
import { activateDialog, deactivateDialog } from './dialog-stack.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { pollEvery } from './polling.js';
// oxlint-disable-next-line import/extensions
import { UI_LOCALE } from './dom.js';
/** Empty form fields carry no choice. */
export function optionalText(value) {
  return value === '' ? undefined : value;
}

const PHASES = ['preparing', 'building', 'activating', 'live'];
/** A site whose database is on its own server: the build makes it ready there, a step of its own. */
const PHASES_WITH_DATABASE = ['preparing', 'building', 'migrating', 'activating', 'live'];

const phasesOf = (release) => (release?.target?.database?.onServer === true ? PHASES_WITH_DATABASE : PHASES);
// In the merchant's words — no queue, environment, production build or traffic switch.
const PHASE_LABELS = {
  queued: 'بدأنا',
  preparing: 'نجهّز موقعك للنشر',
  building: 'نبني موقعك',
  migrating: 'نجهّز بيانات موقعك',
  activating: 'نتأكّد أنّ موقعك يعمل، ثمّ نفتحه لزوّارك',
  live: 'موقعك يعمل',
  failed: 'تعذّر النشر',
};

const DOMAIN_RE = /^(?=.{1,253}$)(?!.*\.\.)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
/**
 * Where this page once kept the merchant's choice — in this browser alone. ⚠️
 * A payment made on another device, or a cleared tab, lost the journey (audit,
 * 2026-09-30). The choice is the server's launch now (`/api/projects/:id/launch`);
 * a draft left here by an older page is read once, carried to the server, and
 * dropped (`takeLegacyDraft`). Nothing writes this key any more.
 */
const PENDING_KEY = 'nobel.pending-publish';
/** What a pressed checkout says while it opens the payment page — busy beside it, and deaf to a second press. */
const PAYING_SAID = 'جارٍ التحويل للدفع…';
/** What a step's action answers when it sent the page elsewhere — see `footer`. */
const LEAVING = 'leaving';

const DOMAIN_INTENT_TTL_MS = 30 * 24 * 60 * 60_000;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/**
 * What a card includes, one line each — the eye reads a list it can count, not
 * «a · b · c» run together in small grey. The words are the same, so a reader
 * of `textContent` still finds every one of them.
 */
function planLines(items) {
  const list = node('span', 'publish-plan-lines');
  items.forEach((item) => list.append(node('span', 'publish-plan-line', item)));
  return list;
}

function button(label, className = 'bordered') {
  const control = node('button', className, label);
  control.type = 'button';
  return control;
}

/**
 * «منذ …» in Arabic's own counting — minutes, hours, then days — for how long
 * something has been wrong. Said from the platform's moment, never guessed.
 */
export function sinceSaid(at, now = Date.now(), word = 'منذ') {
  const n = (count) => new Intl.NumberFormat(UI_LOCALE).format(count);
  const minutes = Math.max(1, Math.floor((now - at) / 60_000));
  const said = (one, two, few, many, count) => (count === 1 ? one : count === 2 ? two : count <= 10 ? `${n(count)} ${few}` : `${n(count)} ${many}`);
  if (minutes < 60) return `${word} ${said('دقيقة', 'دقيقتين', 'دقائق', 'دقيقة', minutes)}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${word} ${said('ساعة', 'ساعتين', 'ساعات', 'ساعة', hours)}`;
  const days = Math.floor(hours / 24);
  return `${word} ${said('يوم', 'يومين', 'أيّام', 'يومًا', days)}`;
}

/**
 * A published site's health in the three words its owner reads — the
 * platform's reading (`siteHealth.ts`), drawn the same on every screen:
 * «يعمل», «متعثّر منذ …», «متوقّف». Nothing when nobody has asked lately:
 * the caller then says only what is cheap and true («منشور»).
 */
export function siteHealthSaid(health, now = Date.now()) {
  if (!health || !health.state) return undefined;
  if (health.state === 'up') return { label: 'يعمل', tone: 'ok' };
  // Not read by the last check: neither green nor red — the platform is asking again.
  if (health.state === 'checking') {
    return { label: 'نتحقّق', tone: 'wait', heading: 'نتحقّق من موقعك الآن', note: 'لم نتمكّن من سؤال موقعك في الفحص الأخير — نعيد المحاولة تلقائيًّا كلّ دقيقة.' };
  }
  const since = Number.isFinite(health.since) ? ` ${sinceSaid(health.since, now)}` : '';
  if (health.state === 'down' && health.why !== 'failing') {
    return { label: 'متوقّف', tone: 'bad', note: `لا يردّ على زوّاره${since} — فريقنا يعمل عليه الآن، وبياناتك محفوظة.` };
  }
  return {
    label: `متعثّر${since}`,
    tone: health.state === 'down' ? 'bad' : 'warn',
    note: health.why === 'failing'
      ? 'يُعرض لزوّاره ولا يحفظ الطلبات الجديدة — فريقنا يعمل عليه.'
      : 'لا يردّ على زوّاره الآن — نعيد تشغيله تلقائيًّا، وفريقنا يتابعه إن طال.',
  };
}

/**
 * The DNS records a domain needs, as one table with a copy button per value —
 * the success screen's, and the domains dialog's when a linked name broke:
 * one drawing, so the two never disagree about what to type.
 */
export function dnsRecordsTable(records) {
  const table = node('div', 'publish-dns-table');
  table.setAttribute('role', 'table');
  const labels = node('div', 'publish-dns-row publish-dns-labels');
  labels.setAttribute('role', 'row');
  for (const label of ['النوع', 'الاسم', 'القيمة', '']) labels.append(node('span', '', label));
  table.append(labels);
  const ltrNode = (tag, className, text) => {
    const element = node(tag, className, text);
    element.dir = 'ltr';
    return element;
  };
  for (const record of records) {
    const row = node('div', 'publish-dns-row');
    row.setAttribute('role', 'row');
    const copy = button('نسخ', 'publish-dns-copy');
    copy.setAttribute('aria-label', `نسخ قيمة سجلّ ${record.type}`);
    const value = ltrNode('code', 'publish-dns-value', record.value);
    copy.onclick = async () => {
      // «نُسخ» only when it was: a page without clipboard access selects the value for the merchant to copy.
      const copied = await (navigator.clipboard?.writeText(record.value).then(() => true, () => false) ?? Promise.resolve(false));
      if (!copied) {
        const range = document.createRange();
        range.selectNodeContents(value);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
      copy.textContent = copied ? 'نُسخ' : 'انسخ يدويًّا';
      setTimeout(() => { copy.textContent = 'نسخ'; }, copied ? 1400 : 3000);
    };
    row.append(
      ltrNode('span', 'publish-dns-type', record.type),
      ltrNode('code', 'publish-dns-host', record.name),
      value,
      copy,
    );
    table.append(row);
  }
  return table;
}

function readPending() {
  try {
    const value = JSON.parse(optionalText(localStorage.getItem(PENDING_KEY)) ?? 'null');
    return value && typeof value.projectId === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** An older page's draft for this site, read once and dropped — see `PENDING_KEY`. A month is the longest any kept one. */
function takeLegacyDraft(projectId) {
  const draft = readPending();
  if (draft === undefined || draft.projectId !== projectId) return undefined;
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    // Nothing to drop where nothing could be kept.
  }
  return Number.isFinite(draft.createdAt) && Date.now() - draft.createdAt < DOMAIN_INTENT_TTL_MS ? draft : undefined;
}

function inputField(label, value, placeholder) {
  const wrap = node('label', 'publish-field');
  wrap.append(node('span', '', label));
  const input = node('input');
  input.type = 'text';
  input.value = value ?? '';
  input.placeholder = placeholder ?? '';
  input.autocomplete = 'off';
  input.autocapitalize = 'off';
  input.spellcheck = false;
  input.dir = 'ltr';
  wrap.append(input);
  return { wrap, input };
}

const CHECKOUT_KEYS = 'nobel.checkout-keys';
/** A little short of the payment page's own day: a key handed back must still name a page that can be paid. */
const CHECKOUT_KEY_TTL_MS = 23 * 60 * 60_000;

/**
 * The page's name for one checkout of a thing that is made before it is paid
 * for — a server. The same for every press of the same choice, on this page
 * and after a reload, so the platform hands a second press the first one's
 * order and payment page (`purchaseIdFor`); a new one the moment anything
 * chosen changes. ⚠️ Each press made a new order: two invoices, and two
 * machines if both were paid (audit, 2026-09-30). Without storage it still
 * holds for the life of the page.
 */
const heldKeys = new Map();

/** How the server begins its refusal for a name whose payment page the gateway closed (`NAME_PAGE_OVER`). */
const NAME_PAGE_OVER_SAID = 'انتهت صفحة الدفع السابقة';

export function checkoutKeyFor(choice) {
  const said = JSON.stringify(choice);
  let kept = {};
  try {
    kept = JSON.parse(optionalText(localStorage.getItem(CHECKOUT_KEYS)) ?? '{}') ?? {};
  } catch {
    kept = {};
  }
  const now = Date.now();
  for (const [name, entry] of Object.entries(kept)) {
    if (!Number.isFinite(entry?.at) || now - entry.at > CHECKOUT_KEY_TTL_MS) delete kept[name];
  }
  const key = kept[said]?.key ?? heldKeys.get(said) ?? `chk_${typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  heldKeys.set(said, key);
  kept[said] = { key, at: kept[said]?.at ?? now };
  try {
    localStorage.setItem(CHECKOUT_KEYS, JSON.stringify(kept));
  } catch {
    // A page without storage keeps its keys for as long as it is open.
  }
  return key;
}

/**
 * The key let go: once its checkout has handed the merchant to the payment
 * page, or has come back finished — paid, refused — the next press of the same
 * choice is a new purchase, never an answer from the old one (review, 2026-09-30).
 */
export function forgetCheckoutKey(choice) {
  const said = JSON.stringify(choice);
  heldKeys.delete(said);
  try {
    const kept = JSON.parse(optionalText(localStorage.getItem(CHECKOUT_KEYS)) ?? '{}') ?? {};
    delete kept[said];
    localStorage.setItem(CHECKOUT_KEYS, JSON.stringify(kept));
  } catch {
    // Nothing kept, nothing to let go.
  }
}

/**
 * The domain owner's details the registrar needs (ICANN), asked once and
 * kept for every name after — one form for the domains console and the
 * publish flow, so the two never ask differently. `save` stores them and
 * answers the profile (or nothing, having said why); `onSaved` goes on.
 */
export function domainOwnerForm({ previous, accountEmail, save: saveProfile, onSaved }) {
  const COUNTRIES = [
    ['KW', 'الكويت', '965'], ['SA', 'السعوديّة', '966'], ['AE', 'الإمارات', '971'], ['QA', 'قطر', '974'],
    ['BH', 'البحرين', '973'], ['OM', 'عُمان', '968'], ['EG', 'مصر', '20'], ['JO', 'الأردن', '962'],
    ['IQ', 'العراق', '964'], ['LB', 'لبنان', '961'], ['MA', 'المغرب', '212'], ['US', 'الولايات المتّحدة', '1'],
    ['GB', 'المملكة المتّحدة', '44'], ['TR', 'تركيا', '90'],
  ];
  const address = previous?.postal_info?.address ?? {};
  const previousCountry = COUNTRIES.find(([code]) => code === address.country_code)?.[0] ?? 'KW';
  const form = node('form', 'dom-owner-form');
  const field = (label, input, wide = false) => {
    const wrap = node('label', `dom-field${wide ? ' wide' : ''}`);
    wrap.append(node('span', '', label), input);
    return wrap;
  };
  const text = (value, options_ = {}) => {
    const input = node('input');
    input.type = options_.type ?? 'text';
    input.value = value ?? '';
    input.required = options_.required === true;
    input.maxLength = options_.max ?? 160;
    if (options_.placeholder) input.placeholder = options_.placeholder;
    if (options_.ltr) input.dir = 'ltr';
    if (options_.autocomplete) input.autocomplete = options_.autocomplete;
    return input;
  };
  const name = text(previous?.postal_info.name, { required: true, autocomplete: 'name', placeholder: 'كما في الهويّة' });
  const country = node('select');
  for (const [code, label] of COUNTRIES) {
    const option = node('option', '', label);
    option.value = code;
    option.selected = code === previousCountry;
    country.append(option);
  }
  const dial = node('span', 'dom-dial');
  const phoneLocal = previous?.phone?.split('.')[1] ?? '';
  const phone = text(phoneLocal, { type: 'tel', required: true, ltr: true, autocomplete: 'tel-national', placeholder: '5XXXXXXX', max: 15 });
  const phoneWrap = node('div', 'dom-phone');
  phoneWrap.append(phone, dial);
  const showDial = () => { dial.textContent = `+${COUNTRIES.find(([code]) => code === country.value)?.[2] ?? ''}`; };
  country.onchange = showDial;
  showDial();
  const city = text(address.city, { required: true, autocomplete: 'address-level2', max: 100 });
  const street = text(address.street, { required: true, autocomplete: 'street-address', max: 255, placeholder: 'المنطقة، القطعة، الشارع، المنزل' });

  form.append(
    field('الاسم الكامل', name, true),
    field('الدولة', country),
    field('رقم الجوال', phoneWrap),
    field('المدينة', city),
    field('العنوان', street, true),
  );

  const more = node('details', 'dom-more wide');
  more.append(node('summary', '', 'تفاصيل اختياريّة'));
  const email = text(previous?.email ?? accountEmail?.() ?? '', { type: 'email', ltr: true, max: 254, autocomplete: 'email' });
  const state = text(address.state === address.city ? '' : address.state, { max: 100, placeholder: 'إن تركتها نستعمل المدينة' });
  const postal = text(address.postal_code === '00000' ? '' : address.postal_code, { ltr: true, max: 32, placeholder: 'إن لم تعرفه اتركه' });
  const organization = text(previous?.postal_info.organization, { placeholder: 'إن كان الدومين باسم شركة' });
  const extra = node('div', 'dom-more-grid');
  extra.append(field('البريد', email), field('المحافظة', state), field('الرمز البريدي', postal), field('الشركة', organization));
  more.append(extra);
  form.append(more);

  const error = node('p', 'srv-error');
  const save = button('احفظ وتابع', 'primary');
  save.type = 'submit';
  const bar = node('div', 'srv-footer wide');
  bar.append(save);
  form.append(error, bar);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const digits = phone.value.replaceAll(/\D/g, '').replace(/^0+/, '');
    const code = COUNTRIES.find(([iso]) => iso === country.value)?.[2] ?? '';
    if (digits.length < 6) {
      error.textContent = 'اكتب رقم الجوال بالأرقام فقط، بلا مفتاح الدولة.';
      return;
    }
    const address_ = (optionalText(email.value.trim()) ?? accountEmail?.()) ?? '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address_)) {
      more.open = true;
      error.textContent = 'اكتب بريدًا صالحًا في التفاصيل الاختياريّة.';
      return;
    }
    error.textContent = '';
    save.disabled = true;
    let profile;
    try {
      profile = await saveProfile({
        email: address_,
        phone: `+${code}.${digits}`,
        postal_info: {
          name: name.value.trim(),
          organization: optionalText(organization.value.trim()) ?? undefined,
          address: {
            street: street.value.trim(),
            city: city.value.trim(),
            state: optionalText(state.value.trim()) ?? city.value.trim(),
            postal_code: optionalText(postal.value.trim()) ?? '00000',
            country_code: country.value,
          },
        },
      });
    } catch (error) {
      // Said where it was typed: the form stays, with everything in it.
      error.textContent = error?.message ?? 'تعذّر حفظ بيانات المالك الآن — أعد المحاولة.';
      return;
    } finally {
      save.disabled = false;
    }
    if (profile) await onSaved(profile);
  };
  return form;
}

export function createPublishFlow(options) {
  let view;
  let session;
  let slugTimer;
  let slugCheck = 0;
  let statusTimer;
  let publishing = false;
  let concealed = false;

  /**
   * Back from the payment page by the browser's own «back»: the page comes back
   * as it was left — its pay button still turning and deaf to presses. Drawn
   * again, it answers (review, 2026-09-30).
   */
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && session && view && !view.classList.contains('hidden')) render();
  });

  /**
   * The flow covers the whole page, so the browser's own Back closes it — as
   * Escape does — and nothing is left drawn over the screen underneath. ⚠️
   * Back changed the screen beneath with the flow still up, and a later tick
   * found no project behind it and threw (audit, 2026-09-30). One entry is
   * pushed while it is open, at the same address, so the page's own routing
   * reads Back as «stay here».
   */
  let historyEntered = false;
  function enterHistory() {
    if (historyEntered) return;
    try {
      history.pushState(history.state, '', location.href);
      historyEntered = true;
    } catch {
      // A page that cannot push still closes by its button and by Escape.
    }
  }
  window.addEventListener('popstate', () => {
    if (!historyEntered) return;
    historyEntered = false;
    if (view && !view.classList.contains('hidden')) close();
  });
  function showView() {
    const root = ensureView();
    root.classList.remove('hidden');
    activateDialog(root, () => {
      if (!root.querySelector('.publish-actions[aria-busy="true"]')) close();
    });
    root.focus();
    return root;
  }

  function ensureView() {
    if (view) return view;
    view = node('section', 'publish-flow hidden');
    view.setAttribute('role', 'dialog');
    view.tabIndex = -1;
    view.setAttribute('aria-modal', 'true');
    view.setAttribute('aria-label', 'نشر المشروع');
    document.body.append(view);
    return view;
  }

  /** A private server size from the catalogue, shaped like a plan for the screens that read one. */
  function serverPlan(id) {
    const server = session?.serverCatalog?.plans?.find((plan) => plan.id === id);
    return server === undefined
      ? undefined
      : { id: server.id, label: `خادمٌ خاصّ · ${server.name}`, dedicated: true, customDomain: true, server };
  }

  /**
   * The room a site takes on a server — chosen once, for a new server or one
   * the merchant already has. The platform's own sizes (`serverCapacity.ts`).
   */
  const SIZE_LABELS = { standard: 'عاديّة', larger: 'أكبر', largest: 'الأكبر' };
  const sizeLabel = (id) => SIZE_LABELS[id] ?? SIZE_LABELS.standard;
  /** The rooms and what each holds — the platform's numbers, written as the server cards beside them write theirs. */
  function siteSizes() {
    return (session.serverCatalog?.sizes ?? [])
      .filter((size) => SIZE_LABELS[size.id] !== undefined)
      .map((size) => [size.id, SIZE_LABELS[size.id], `${size.memoryGb} ج.ب ذاكرة · ${size.diskGb} ج.ب مساحة`]);
  }

  /** «يتّسع لـ…» in Arabic's own counting. */
  function sitesSaid(count) {
    const n = new Intl.NumberFormat(UI_LOCALE).format(count);
    if (count === 1) return 'لموقعٍ واحد';
    if (count === 2) return 'لموقعين';
    return count <= 10 ? `لـ${n} مواقع` : `لـ${n} موقعًا`;
  }

  /** A server the merchant already has, shaped like a plan for the screens that read one. */
  function seatPlan(id) {
    if (typeof id !== 'string' || !id.startsWith('seat:')) return undefined;
    const server = session?.dedicated?.owned?.find((item) => `seat:${item.id}` === id);
    return server === undefined
      ? undefined
      : { id, label: `خادمك «${server.name}»`, seatOn: server.id, customDomain: true, server };
  }

  /** Whether this site, in its chosen room, can go onto that server now — and if not, why. */
  function seatRefusal(server) {
    if (server.state === 'preparing') return 'يُجهَّز الآن — تضيف موقعك إليه حين يجهز';
    if (server.state === 'ending') {
      const end = server.endsAt ? new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: 'medium' }).format(new Date(server.endsAt)) : '';
      return `ينتهي${end ? ` في ${end}` : ''} — لا يُضاف إليه موقعٌ جديد`;
    }
    if (server.state === 'down') return 'خادمك لا يُجيب الآن، وفريقنا يتابعه';
    if ((server.left?.[session.seatSize] ?? 0) > 0) return undefined;
    return (server.left?.standard ?? 0) > 0
      ? 'لا يتّسع لموقعٍ بهذه المساحة — اختر مساحةً أصغر أو خادمًا آخر'
      : 'خادمك ممتلئ — اختر خادمًا أكبر أو خادمًا آخر';
  }

  /** How long a server takes, in the platform's one sentence — see `SERVER_SETUP`. */
  function setupSaid() {
    return session?.serverCatalog?.setup?.said ?? 'عادةً خلال ساعة';
  }

  /**
   * Whether «نراسلك» is true: mail goes to a proved address only, so it is
   * promised only then. `unconfirmed` is asked to prove it in the promise's
   * place; `none` — no mail here, or not known — is promised nothing.
   */
  const mailState = () => options.mail?.() ?? 'none';
  const told = (sentence) => (mailState() === 'confirmed' ? sentence : '');
  /** «Prove your address» where the promise would have been, with its button. */
  function confirmMailRow(why) {
    const row = node('p', 'publish-mail-confirm');
    row.append(node('span', '', `بريدك غير مؤكَّد — ${why}`));
    const go = node('button', 'publish-link', 'أكّد الآن');
    go.type = 'button';
    go.onclick = () => options.confirmMail?.();
    row.append(go);
    return row;
  }

  /** «قبل …» in Arabic's own counting — hours, then days. */
  function agoSaid(at) {
    const hours = Math.floor((Date.now() - at) / 3_600_000);
    const n = (count) => new Intl.NumberFormat(UI_LOCALE).format(count);
    if (hours < 1) return 'قبل أقلّ من ساعة';
    if (hours < 24) return hours === 1 ? 'قبل ساعة' : hours === 2 ? 'قبل ساعتين' : hours <= 10 ? `قبل ${n(hours)} ساعات` : `قبل ${n(hours)} ساعة`;
    const days = Math.floor(hours / 24);
    return days === 1 ? 'قبل يوم' : days === 2 ? 'قبل يومين' : days <= 10 ? `قبل ${n(days)} أيّام` : `قبل ${n(days)} يومًا`;
  }

  /**
   * When this site's data was last copied off its server, sealed and proved —
   * the platform's word (`lastCopyOf`), or nothing until there is one.
   */
  function lastCopyRow(at) {
    if (!Number.isFinite(at)) return undefined;
    return node('p', 'publish-last-copy', `آخر نسخةٍ من بيانات موقعك محفوظةٌ خارج خادمه: ${agoSaid(at)}`);
  }

  /**
   * Back to the build before — offered only where the platform says it may be
   * (`mayRollBack`), and asked in the words that say what does not change.
   */
  function rollbackRow() {
    const release = session.project.release;
    if (release?.mayRollBack !== true || !Number.isFinite(release.servingPublishedAt)) return undefined;
    const when = new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(release.servingPublishedAt));
    const row = node('div', 'publish-rollback');
    const label = `الرجوع إلى النسخة المنشورة السابقة (${when})`;
    const back = button(label, 'publish-link');
    back.onclick = async () => {
      if (!window.confirm(`يعود موقعك لزوّاره كما كان في ${when}. طلباتك وبياناتك الحاليّة تبقى كما هي. ملفّات عملك في الاستوديو لا تتغيّر.`)) return;
      back.disabled = true;
      back.textContent = 'نعيد النسخة السابقة…';
      try {
        const answer = await options.api(`/api/projects/${session.project.projectId}/rollback`, { method: 'POST', body: {} });
        if (answer?.accepted === true) {
          await options.refreshProjects();
          options.toast('قُبل طلب التراجع؛ نتابع تأكيد النتيجة.');
          close();
          return;
        }
        // Done is done: a list that does not refresh now is not a failed roll-back — its own answer carries the site.
        await options.refreshProjects().catch(() => undefined);
        session.project = options.getProject() ?? answer.project ?? session.project;
        if (session.project.release?.mayRollBack === true && answer.project !== undefined) session.project = answer.project;
        options.toast(`عاد موقعك لزوّاره كما كان في ${when}.`);
        render();
      } catch (error) {
        options.toast(error.message ?? 'تعذّر الرجوع إلى النسخة السابقة — موقعك يعمل كما كان.');
        // What the platform offers now: a «never» from the host takes the way back off the screen.
        await options.refreshProjects().catch(() => undefined);
        session.project = options.getProject() ?? session.project;
        if (session.project.release?.mayRollBack === true) {
          back.disabled = false;
          back.textContent = label;
        } else {
          render();
        }
      }
    };
    row.append(back);
    return row;
  }

  /**
   * Where the domain chosen for this site stands while the platform links it
   * (`domainLinks.ts`) — the server's word, drawn as it is.
   */
  function domainLinkRow(link) {
    if (!link || !link.state) return undefined;
    const name = link.domain ?? 'دومينك';
    const at = Number.isFinite(link.nextAt) ? new Intl.DateTimeFormat(UI_LOCALE, { timeStyle: 'short' }).format(new Date(link.nextAt)) : undefined;
    const said = link.state === 'handed-over' ? `لم نتمكّن من ربط ${name} تلقائيًّا — فريقنا يتابعه، ولا تحتاج أن تفعل شيئًا.`
        : link.state === 'retrying' ? `نعيد محاولة ربط ${name} بموقعك${at ? ` عند ${at}` : ' قريبًا'}.`
          : `نربط ${name} بموقعك تلقائيًّا فور اكتمال ${link.waitingFor === 'dns' ? 'إعداد DNS له' : 'تسجيله'}.`;
    return node('p', `publish-domain-link ${link.state}`, said);
  }

  /**
   * A domain bought elsewhere, linked with this publish: the records its owner
   * still has to add at their registrar, and where it stands. ⚠️ The publish
   * answer carried them and the success screen drew none, so it said «live»
   * over a domain that would never answer (audit, 2026-09-30). Under
   * «إعداد الدومين», with the state beside the name, kept current: open while
   * the records are awaited — the one thing left for the merchant to do — and
   * folded once they are seen, so the success stays the success.
   */
  const DOMAIN_STATES = {
    pending: ['بانتظار السجلّات', 'waiting'],
    verified: ['تمّ التحقّق', 'ok'],
    active: ['يعمل', 'ok'],
  };
  let domainTimer;

  function domainPill(state) {
    const [said, tone] = DOMAIN_STATES[state] ?? DOMAIN_STATES.pending;
    const pill = node('span', `publish-dns-pill ${tone}`, said);
    pill.setAttribute('role', 'status');
    return pill;
  }

  /** A name or a value that reads left to right inside the Arabic line around it. */
  function ltr(tag, className, text) {
    const element = node(tag, className, text);
    element.dir = 'ltr';
    return element;
  }

  function domainSetupBlock() {
    const setup = session.domainSetup;
    if (!setup || !Array.isArray(setup.records) || setup.records.length === 0) return undefined;
    const fold = node('details', 'publish-dns');
    fold.open = (setup.state ?? 'pending') === 'pending';
    const head = node('summary', 'publish-dns-head');
    head.append(node('b', '', 'إعداد الدومين'), ltr('bdi', 'publish-dns-name', setup.display ?? setup.domain), domainPill(setup.state));
    fold.append(head);
    fold.append(node('p', 'publish-dns-lead', 'أضف هذه السجلّات في إعدادات DNS عند الجهة التي اشتريت منها الدومين، واتركها كما هي — نتحقّق تلقائيًّا خلال دقائق.'));
    const table = dnsRecordsTable(setup.records);
    fold.append(table);
    for (const said of setup.notes ?? []) fold.append(node('p', 'publish-dns-note', said));
    return fold;
  }

  /** Asks where the domain stands until it works, redrawing only its pill. */
  function followDomain() {
    clearInterval(domainTimer);
    if (!session.domainSetup || session.domainSetup.state === 'active') return;
    const asking = session;
    domainTimer = pollEvery(async () => {
      if (session !== asking || !session.domainSetup) {
        clearInterval(domainTimer);
        return;
      }
      try {
        const answer = await options.api(`/api/projects/${session.project.projectId}/domains`);
        if (session !== asking || !session.domainSetup) return;
        const row = answer.domains?.find((item) => item.domain === session.domainSetup.domain);
        if (!row) return;
        session.domainSetup = { ...session.domainSetup, state: row.state, records: row.dnsRecords ?? session.domainSetup.records };
        view?.querySelector('.publish-dns-pill')?.replaceWith(domainPill(row.state));
        // Seen: its records are done with, so they fold away.
        const fold = view?.querySelector('.publish-dns');
        if (fold && row.state !== 'pending') fold.open = false;
        if (row.state === 'active') clearInterval(domainTimer);
      } catch {
        // A missed answer is not a domain that failed; the next tick asks again.
      }
    }, 20_000);
  }

  /** The first outside domain of this site still being set up, from its listing — for a site published onto its own server. */
  async function findDomainSetup() {
    const answer = await options.api(`/api/projects/${session.project.projectId}/domains`).catch(() => undefined);
    const row = answer?.domains?.find((item) => item.control !== 'managed' && item.state !== 'active'
      && Array.isArray(item.dnsRecords) && item.dnsRecords.length > 0);
    return row && { domain: row.domain, display: row.display, state: row.state, records: row.dnsRecords, notes: row.dnsNotes };
  }

  /**
   * When this page last heard from the server — so an hour's wait on a step
   * that has not moved reads as waiting, not as a page that froze.
   */
  function heardRow() {
    // Present from the first moment, so a tick only ever moves its words — never redraws the screen round it.
    if (!Number.isFinite(session.heardAt)) return node('p', 'publish-heard', 'نتابع التقدّم…');
    const seconds = Math.max(0, Math.floor((Date.now() - session.heardAt) / 1000));
    const minutes = Math.floor(seconds / 60);
    const n = new Intl.NumberFormat(UI_LOCALE).format(minutes);
    const ago = minutes === 1 ? 'دقيقة' : minutes === 2 ? 'دقيقتين' : minutes <= 10 ? `${n} دقائق` : `${n} دقيقة`;
    return node('p', 'publish-heard', seconds < 60 ? 'آخر تحقّق قبل ثوانٍ' : `آخر تحقّق قبل ${ago} — نعيد السؤال`);
  }

  /** The plan a site already on its own server holds — hidden from every list, and never bought here. */
  const ON_OWN_SERVER = { id: 'dedicated', label: 'خادمك الخاصّ', customDomain: true, onOwnServer: true };

  function selectedPlan() {
    if (session?.planId === ON_OWN_SERVER.id) return ON_OWN_SERVER;
    return seatPlan(session?.planId) ?? serverPlan(session?.planId) ?? session?.plans?.plans?.find((plan) => plan.id === session.planId);
  }

  /**
   * The paid plan this site held and let lapse, when it has one — its card
   * says «جدّد», and the free card beside it is not a way to publish it.
   */
  function lapsedPlan() {
    const held = session?.plans?.plans?.find((plan) => plan.id === session.plans.current);
    return held?.priceYearUsd > 0 && held.action === 'subscribe' ? held : undefined;
  }

  /** Whether the chosen plan is billed by term — the rows and the bill that show a term read this. */
  function paidTerm(plan) {
    return plan?.dedicated === true || plan?.priceYearUsd > 0;
  }

  function planDecision() {
    const plan = selectedPlan();
    if (plan?.dedicated) {
      return { blocked: session.dedicated?.available !== true || (plan.server.holds?.[session.seatSize] ?? 1) === 0, checkout: true, dedicated: true };
    }
    // Onto a server the merchant already has: nothing bought.
    if (plan?.seatOn) {
      return { blocked: session.dedicated?.available !== true || seatRefusal(plan.server) !== undefined, checkout: false, seat: true };
    }
    // Publishing onto the site's own server needs the server answering, and no
    // automatic delivery already on its way there.
    if (plan?.onOwnServer) {
      return { blocked: session.dedicated?.hostReady !== true || session.dedicated?.stage === 'publishing', checkout: false };
    }
    const action = plan?.action;
    const freeCurrent = plan?.id === session.plans.current && plan?.priceYearUsd === 0;
    const checkout = plan?.priceYearUsd > 0 && (action === 'subscribe' || action === 'upgrade');
    // Money for this site's hosting held: no second payment — publish on the plan it has until it is settled.
    const held = checkout && session.plans.subscription?.held === true;
    return {
      blocked: plan === undefined || action === undefined
        || action === 'schedule-downgrade' || action === 'contact-support'
        || action === 'unavailable' && !freeCurrent
        || held,
      checkout,
      held,
    };
  }

  /**
   * Which roads to a domain this site may take — the platform's one answer
   * (`domainRoads.ts`), read here and never worked out again. ⚠️ This page
   * decided «may buy» for itself while the domains console and the routes
   * decided otherwise, so a free-plan merchant could pay for a name nothing
   * would link (audit, 2026-09-30). A road that cannot complete is drawn
   * disabled with its one reason; an answer that did not come is all closed.
   */
  const CLOSED_ROADS = { buy: false, connectOwned: false, connectExternal: false };
  const domainRoads = () => session.plans.domain?.roads ?? CLOSED_ROADS;

  /**
   * The merchant's choice as the server keeps it — the launch
   * (`launches.ts`): where visitors reach the site, and what runs it. Written
   * at review, read back on any device; nothing about it lives in this browser.
   */
  function choiceOf() {
    const address = session.addressMode === 'external' ? { kind: 'external', domain: session.customDomain }
      : session.addressMode === 'owned' ? { kind: 'owned', domainId: session.ownedDomainId }
        : session.addressMode === 'buy' ? { kind: 'new', domain: session.newDomain?.order?.domain, orderId: session.newDomain?.order?.id }
          : { kind: 'sawiha', slug: optionalText(session.slug) ?? undefined };
    const plan = selectedPlan();
    const decision = planDecision();
    const hosting = plan?.onOwnServer ? { kind: 'own-server' }
      : plan?.seatOn ? { kind: 'server-seat', serverId: plan.seatOn, seat: session.seatSize }
        : plan?.dedicated ? { kind: 'server-new', planId: plan.id, term: session.term, seat: session.seatSize }
          : decision.checkout ? { kind: 'shared', planId: plan.id, term: session.term }
            : plan?.priceYearUsd === 0 ? { kind: 'free' } : { kind: 'current' };
    return { address, hosting };
  }

  /** What this launch buys — a new name, a new server, a paid plan — in the order they are delivered. */
  function purchases() {
    const { address, hosting } = choiceOf();
    return [
      ...(address.kind === 'new' ? ['domain'] : []),
      ...(hosting.kind === 'server-new' ? ['server'] : []),
      ...(hosting.kind === 'shared' ? ['hosting'] : []),
    ];
  }

  /** Written at review, and again once a single thing's own checkout answered — the server keeps it, never this page. */
  async function writeLaunch(purchaseId) {
    const answer = await options.api(`/api/projects/${session.project.projectId}/launch`, {
      method: 'PUT',
      body: { ...choiceOf(), purchaseId },
    });
    session.launch = answer.launch ?? session.launch;
    return session.launch;
  }

  /** The legacy console return, read off an older page's draft only — nothing new is written there. */
  function pendingDomainProject(orderId) {
    const draft = readPending();
    return typeof orderId === 'string' && draft?.intent === 'domain' && draft.domainOrderId === orderId
      && Number.isFinite(draft.createdAt) && Date.now() - draft.createdAt < DOMAIN_INTENT_TTL_MS
      ? draft.projectId
      : undefined;
  }

  function selectedAddress() {
    if (session.addressMode === 'external') return session.customDomain;
    if (session.addressMode === 'owned') {
      const owned = session.domainView?.domains?.find((domain) => domain.id === session.ownedDomainId);
      return owned?.display ?? owned?.domain ?? 'اختر دومينًا من حسابك';
    }
    // The name chosen — the address visitors will reach — once there is one.
    if (session.addressMode === 'buy') return session.newDomain?.order?.domain ?? session.launch?.address?.domain ?? 'اختر دومينًا جديدًا';
    return session.slugInfo?.url ?? session.project.liveUrl ?? 'عنوان سويها المجاني';
  }

  // In the merchant's words: what their data is and where, never the engine that holds it.
  function databaseLabel() {
    const database = session.project.release?.target?.database;
    if (database?.kind === 'provisioning') return 'نجهّز قاعدة بيانات موقعك';
    if (database?.kind === 'managed' && database.onServer === true) return 'قاعدة بيانات موقعك على خادمه';
    if (database?.kind === 'managed') return 'قاعدة بيانات موقعك';
    if (database?.kind === 'embedded') return 'بيانات موقعك داخل بيئته';
    if (database?.kind === 'none') return 'لا توجد قاعدة بيانات';
    return 'تُحدّد أثناء النشر';
  }

  function close() {
    concealed = true;
    ensureView().classList.add('hidden');
    deactivateDialog(view);
    clearTimeout(slugTimer);
    clearInterval(statusTimer);
    clearInterval(dedicatedTimer);
    clearInterval(domainTimer);
    clearInterval(launchTimer);
    // Its timer is gone with it: shown again, a release still under way is found and followed afresh.
    following = false;
    // Its own history entry goes with it — Back after closing is the page's own Back again.
    if (historyEntered) {
      historyEntered = false;
      history.back();
    }
  }

  function header() {
    const bar = node('header', 'publish-flow-head');
    const title = node('div', 'publish-flow-title');
    title.append(
      node('span', 'publish-eyebrow', session.project.publishedAt ? 'تحديث الإنتاج' : 'إطلاق المشروع'),
      node('h2', '', session.project.publishedAt ? 'نشر آخر التعديلات' : 'نشر المشروع'),
    );
    const dismiss = button(publishing || following ? 'إخفاء' : 'إغلاق', 'publish-close');
    dismiss.onclick = close;
    bar.append(title);
    /**
     * Hosting and the domain of a site already out live here, beside the
     * publish they belong to, and no longer as a top-bar button of their own.
     * A first launch has no use for it: its address and hosting are the steps.
     */
    if (session.project.publishedAt && options.openHosting && !publishing && !following) {
      const hosting = button('الاستضافة والنطاق', 'publish-hosting');
      hosting.onclick = () => { close(); options.openHosting(); };
      bar.append(hosting);
    }
    bar.append(dismiss);
    return bar;
  }

  function navigation() {
    const nav = node('nav', 'publish-flow-steps');
    const steps = [['address', 'العنوان'], ['hosting', 'الاستضافة'], ['review', 'المراجعة'], ['progress', 'النشر']];
    const at = session.step === 'dedicated' || session.step === 'launch' ? 'progress' : session.step;
    const current = steps.findIndex(([id]) => id === at);
    steps.forEach(([id, label], index) => {
      const item = node('button', `publish-flow-step${index < current ? ' done' : index === current ? ' on' : ''}`);
      item.type = 'button';
      item.disabled = publishing || following || session.step === 'dedicated' || session.step === 'launch' || id === 'progress' || index > current;
      if (!item.disabled) item.onclick = () => { session.step = id; render(); };
      item.append(node('span', '', index < current ? '✓' : String(index + 1)), node('b', '', label));
      nav.append(item);
    });
    return nav;
  }

  /** A site already on its own server: what it runs on and until when. */
  function dedicatedStanding() {
    const box = node('div', 'publish-dedicated-standing');
    const server = session.dedicated?.server;
    const size = session.serverCatalog?.plans?.find((plan) => plan.id === server?.planId);
    const neighbours = server?.sites ?? [];
    box.append(node('b', '', neighbours.length > 1
      ? `موقعك على خادمك «${server.name}»${size ? ` · ${size.name}` : ''}`
      : `موقعك على خادمه الخاصّ${size ? ` · ${size.name}` : ''}`));
    if (server?.paidThrough) {
      box.append(node('span', '', `مدفوعٌ حتّى ${new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: 'medium' }).format(new Date(server.paidThrough))}`));
    }
    const stage = session.dedicated?.stage;
    const said = session.dedicated?.hostReady !== true
      ? 'خادم موقعك لا يُجيب الآن، وفريقنا يتابعه — يعود النشر متاحًا حين يعود.'
      : stage === 'ready'
        ? 'الموقع ليس منشورًا على خادمه الآن — انشره من هنا متى شئت.'
        : stage === 'attention'
          ? 'لم ينجح النشر التلقائيّ بعد، وفريقنا يتابعه — ويمكنك النشر من هنا الآن.'
          : undefined;
    if (said) box.append(node('p', 'publish-dedicated-note', said));
    /**
     * ⚠️ A renewal already paid and not applied — under review, or failing to
     * apply — left «جدّد شهرًا» here: a second payment for one term (review,
     * 2026-09-26). `renewable` is false meanwhile; this says why.
     */
    if (server?.heldPayment === 'review') {
      box.append(node('p', 'publish-dedicated-note', 'وصلتنا دفعة تجديد خادمك ولم تتطابق قيمتها مع طلبك، فأوقفناها حتّى يراجعها فريقنا: نُكمل التجديد أو نعيد إليك المبلغ كاملًا. لن نوقف خادمك ما دامت المراجعة جارية — لا تدفع مرّةً أخرى.'));
    } else if (server?.heldPayment === 'grant') {
      box.append(node('p', 'publish-dedicated-note', 'وصلتنا دفعة تجديد خادمك ونُكمل تطبيقها — لن نوقف خادمك قبل ذلك، ولا تدفع مرّةً أخرى.'));
    }
    if (server?.renewable) {
      const price = size?.prices?.month;
      const renew = node('button', 'publish-secondary', price === undefined ? 'جدّد شهرًا' : `جدّد شهرًا · ${options.money(price)}`);
      renew.type = 'button';
      const renewLabel = renew.textContent;
      renew.onclick = async () => {
        // ⚠️ A second press while the first opened its page asked for a second renewal (audit, 2026-09-30).
        if (renew.getAttribute('aria-busy') === 'true') return;
        renew.setAttribute('aria-busy', 'true');
        renew.textContent = PAYING_SAID;
        try {
          const answer = await options.api(`/api/servers/${encodeURIComponent(server.id)}/renew`, { method: 'POST', body: { term: 'month' } });
          if (answer.payUrl) {
            window.location.href = answer.payUrl;
            return;
          }
          options.toast('جُدِّد خادمك.');
        } catch (error) {
          options.toast(error.message);
        }
        renew.removeAttribute('aria-busy');
        renew.textContent = renewLabel;
      };
      box.append(renew);
    }
    // Not while a payment for it is held: decided first, then stopped.
    if (server?.id && !server.endsAt && !server.heldPayment) {
      const stop = node('button', 'publish-link', 'إيقاف التجديد');
      stop.type = 'button';
      stop.onclick = async () => {
        const end = server.paidThrough
          ? new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: 'medium' }).format(new Date(server.paidThrough))
          : 'نهاية المدّة المدفوعة';
        // Every site that stops with it, named: stopping one site's server stops them all.
        const question = neighbours.length > 1
          ? `تبقى هذه المواقع على خادمك حتّى ${end}: ${neighbours.map((name) => `«${name}»`).join('، ')} — ثمّ يُحذف الخادم وكلّ ما عليه. هل توقف التجديد؟`
          : `يبقى موقعك على خادمه حتّى ${end}، ثمّ يُحذف الخادم وكلّ ما عليه. هل توقف التجديد؟`;
        if (!window.confirm(question)) return;
        try {
          await options.api(`/api/servers/${encodeURIComponent(server.id)}/cancel`, { method: 'POST', body: {} });
          session.dedicated = await options.api(`/api/projects/${session.project.projectId}/dedicated`);
          options.toast('أُوقف التجديد — يعمل الخادم حتّى نهاية مدّته.');
          render();
        } catch (error) {
          options.toast(error.message);
        }
      };
      box.append(stop);
    } else if (server?.endsAt) {
      box.append(node('span', '', `يتوقّف في ${new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: 'medium' }).format(new Date(server.endsAt))}`));
    }
    return box;
  }

  const DEDICATED_STAGES = [
    ['paid', 'تمّ الدفع'],
    ['preparing', 'إنشاء خادمك'],
    ['installing', 'نجهّز خادمك للعمل'],
    ['publishing', 'نشر موقعك عليه'],
    ['live', 'يعمل'],
  ];

  /**
   * Where the wait is over, one way or the other. ⚠️ These fell back to the
   * «creating your server» step and kept asking every eight seconds for ever —
   * a cancelled server read as one still being made (notices review,
   * 2026-09-24). Each says what is true instead, and the asking stops.
   */
  const DEDICATED_SETTLED = new Set(['live', 'ended', 'none', 'ready']);

  function settledContent(stage) {
    const content = node('section', 'publish-panel publish-progress-panel');
    const served = Number.isFinite(session.dedicated?.server?.paidThrough);
    const [mark, title, lead] = stage === 'ready'
      ? ['✓', 'خادمك جاهز', 'خادم موقعك يعمل، وموقعك غير منشور عليه الآن — انشره من «نشر» متى شئت.']
      : stage === 'none'
        ? ['', 'لا خادم قيد التجهيز', 'لم نجد طلب خادمٍ لهذا الموقع. إن كنت دفعت للتوّ فأعد فتح «نشر» بعد دقيقة.']
        : served
          ? ['', 'انتهت مدّة خادم موقعك', session.plans?.freeOffered === false
            ? 'انتهت مدّة الخادم الخاصّ لهذا الموقع. يمكنك نشره من جديد باختيار باقةٍ من الاستضافة المشتركة، أو اختيار خادمٍ خاصٍّ جديد له.'
            : 'انتهت مدّة الخادم الخاصّ لهذا الموقع. يمكنك نشره من جديد مجّانًا، أو اختيار خادمٍ خاصٍّ جديد له.']
          : ['!', 'أوقفنا تجهيز خادمك', `لم يكتمل تجهيز خادم هذا الموقع فأوقفناه، ولم تبدأ مدّتك المدفوعة. نعيد إليك المبلغ كاملًا${told('، ونراسلك بذلك')}.`];
    content.append(node('div', 'publish-progress-mark', mark), node('h3', '', title), node('p', 'publish-lead', lead));
    return content;
  }

  /** Whether the site's wait is over: on the shared pool, only once it serves (or has no seat) — its space ready is not yet its site. */
  function dedicatedSettled(dedicated) {
    return dedicated?.shared === true ? ['live', 'none'].includes(dedicated.stage) : DEDICATED_SETTLED.has(dedicated?.stage);
  }

  const POOL_STAGES = [
    ['preparing', 'نجهّز مساحة موقعك'],
    ['publishing', 'ننشره'],
    ['live', 'يعمل'],
  ];

  /**
   * A site on the shared hosting, its space still being made: «يُجهَّز موقعك —
   * ننشره تلقائيًّا حين يجهز», then «يعمل». The platform's words only — no
   * server, no provider, no term: the space is the platform's to make.
   */
  function poolContent(stage) {
    const content = node('section', 'publish-panel publish-progress-panel publish-pool');
    const live = stage === 'live';
    const trouble = live ? siteHealthSaid(session.dedicated?.health) : undefined;
    const sick = trouble !== undefined && trouble.tone !== 'ok';
    content.append(
      node('div', `publish-progress-mark${sick ? ' warn' : ''}`, live && !sick ? '✓' : sick && trouble.tone !== 'wait' ? '!' : ''),
      node('h3', '', sick ? trouble.heading ?? `موقعك ${trouble.label}` : live ? 'موقعك يعمل' : 'يُجهَّز موقعك'),
      node('p', 'publish-lead', sick ? trouble.note : live
        ? `نُشر موقعك على الاستضافة المشتركة، ويعمل دائمًا${told('، ونراسلك بذلك')}.`
        : `ننشره تلقائيًّا حين يجهز — يمكنك إغلاق هذه الصفحة${mailState() === 'confirmed' ? '، ونرسل لك بريدًا حين يعمل' : '، وتجد النتيجة هنا'}.`),
    );
    if (!live && mailState() === 'unconfirmed') content.append(confirmMailRow('أكّده لتصلك رسالة حين يعمل موقعك'));
    const linking = domainLinkRow(session.dedicated?.domainLink);
    if (linking) content.append(linking);
    const order = POOL_STAGES.map(([id]) => id);
    const at = live ? order.length : Math.max(0, order.indexOf(stage));
    const timeline = node('ol', 'publish-timeline');
    POOL_STAGES.forEach(([id, label], index) => {
      const item = node('li', index < at ? 'done' : index === at ? 'active' : '');
      item.dataset.stage = id;
      item.append(node('span', '', index < at ? '✓' : ''), node('b', '', label));
      timeline.append(item);
    });
    content.append(timeline);
    if (live) {
      const setup = domainSetupBlock();
      if (setup) content.append(setup);
      const url = options.liveUrlFor(session.project.projectId);
      if (url) {
        const link = node('a', 'publish-live-link', url);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener';
        content.append(link);
      }
    } else {
      const heard = heardRow();
      if (heard) content.append(heard);
    }
    return content;
  }

  function dedicatedContent() {
    const stage = session.dedicated?.stage ?? 'preparing';
    if (session.dedicated?.shared === true) return poolContent(stage);
    if (DEDICATED_SETTLED.has(stage) && stage !== 'live') return settledContent(stage);
    const content = node('section', 'publish-panel publish-progress-panel');
    const live = stage === 'live';
    const down = stage === 'down';
    // Live is the server's word; whether the site itself answers is the site's (`siteHealth.ts`).
    const trouble = live ? siteHealthSaid(session.dedicated?.health) : undefined;
    const sick = trouble !== undefined && trouble.tone !== 'ok';
    // Onto a server the merchant already had: nothing was paid or made.
    const joined = session.dedicated?.joined === true;
    const paidAt = joined ? undefined : session.dedicated?.server?.paidAt;
    const waited = Number.isFinite(paidAt) ? Math.max(0, Math.floor((Date.now() - paidAt) / 60_000)) : undefined;
    const late = !live && (stage === 'attention' || waited !== undefined
      && waited >= (session.serverCatalog?.setup?.lateMinutes ?? 180));
    content.append(
      node('div', `publish-progress-mark${sick || (!live && (late || down)) ? ' warn' : ''}`, sick ? (trouble.tone === 'wait' ? '' : '!') : live ? '✓' : late || down ? '!' : ''),
      node('h3', '', sick ? trouble.heading ?? `موقعك ${trouble.label}` : live
        ? joined ? 'موقعك يعمل على خادمك' : 'موقعك يعمل على خادمه الخاصّ'
        : down ? 'خادم موقعك لا يُجيب الآن' : late ? joined ? 'نتابع نشر موقعك' : 'نتابع تجهيز خادمك' : joined ? 'ننشر موقعك على خادمك' : 'نجهّز خادمك الخاصّ'),
      node('p', 'publish-lead', sick ? trouble.note : live
        ? joined ? `نُشر موقعك على خادمك${told('، ونراسلك بذلك')}.` : `اكتمل تجهيز الخادم ونُشر موقعك عليه${told('، ونراسلك بذلك')}.`
        : down
          ? `توقّف خادم موقعك عن الإجابة، وفريقنا يتابعه الآن.${told(' ونراسلك إن طال انقطاعه.')}`
          : late
          ? joined
            ? `لم ينجح النشر بعد، وفريقنا يتابعه الآن${told(' وسنراسلك')}.`
            : `تأخّر التجهيز أكثر من المعتاد، وفريقنا يتابعه الآن${told(' وسنراسلك')}. لا تبدأ مدّتك المدفوعة قبل أن يعمل.`
          : `${joined ? 'يُنشر خلال دقائق' : `يجهز ${setupSaid()}`}. يمكنك إغلاق هذه الصفحة: نكمل النشر تلقائيًّا${
            mailState() === 'confirmed' ? ' ونرسل لك بريدًا حين يعمل' : '، وتجد النتيجة هنا'}.`),
    );
    if (!live && mailState() === 'unconfirmed') content.append(confirmMailRow(down ? 'أكّده لتصلك رسائل خادمك' : 'أكّده لتصلك رسالة اكتمال التجهيز'));
    const linking = domainLinkRow(session.dedicated?.domainLink);
    if (linking) content.append(linking);
    if (live) {
      for (const row of [lastCopyRow(session.dedicated?.lastCopyAt), rollbackRow(), domainSetupBlock()]) if (row) content.append(row);
    }
    if (!live && !down && waited !== undefined) {
      const minutes = new Intl.NumberFormat(UI_LOCALE).format(waited);
      content.append(node('p', 'publish-waited', waited < 1 ? 'بدأ التجهيز للتوّ' : `مضت ${minutes} دقيقة منذ الدفع`));
    }
    const stages = joined ? DEDICATED_STAGES.filter(([id]) => id === 'publishing' || id === 'live') : DEDICATED_STAGES;
    const order = stages.map(([id]) => id);
    // `attention` is not a stage of its own: it stops wherever the work was.
    const reached = stage === 'attention' ? session.dedicatedReached ?? (joined ? 0 : 1) : order.indexOf(stage);
    const at = joined ? Math.max(0, reached) : stage === 'awaiting-payment' ? 0 : Math.max(1, reached);
    if (stage !== 'attention') session.dedicatedReached = at;
    const timeline = node('ol', 'publish-timeline');
    // A site that was already live is moved with its data, not published fresh.
    const moving = Boolean(session.project.publishedAt);
    stages.forEach(([id, stageLabel], index) => {
      // Never «paid» before it is: the first step waits for the payment until it has come.
      const label = id === 'paid' && stage === 'awaiting-payment' ? 'بانتظار إتمام الدفع'
        : id === 'publishing' && moving ? 'نقل موقعك وبياناته إليه' : stageLabel;
      // A server that was live and went quiet had finished every step.
      const done = live || down || index < at;
      // Late is its own state — amber, marked and said — never a step that looks not yet begun.
      const current = index === at && !done;
      const item = node('li', done ? 'done' : current ? (late ? 'late' : 'active') : '');
      item.append(node('span', '', done ? '✓' : current && late ? '!' : ''), node('b', '', current && late ? `${label} — أطول من المعتاد، ونحن عليه` : label));
      timeline.append(item);
    });
    content.append(timeline);
    if (!live) {
      const heard = heardRow();
      if (heard) content.append(heard);
    }
    // Where the merchant waits is where they are told what else can reach them.
    // A WhatsApp copy rides on a letter, and no letter goes to an unproved address: offered only where it would arrive.
    if (!live && session.whatsappOffer && options.whatsapp !== undefined && mailState() !== 'unconfirmed') {
      const offer = node('button', 'publish-wa-offer', down ? 'اربط واتساب لتصلك إشعارات خادمك عليه أيضًا' : 'اربط واتساب لتصلك إشعارات التجهيز عليه أيضًا');
      offer.type = 'button';
      offer.onclick = () => options.whatsapp.open();
      content.append(offer);
    }
    if (live) {
      const url = options.liveUrlFor(session.project.projectId);
      if (url) {
        const link = node('a', 'publish-live-link', url);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener';
        content.append(link);
      }
    }
    return content;
  }

  /**
   * A tick redraws the screen only when what it says changed; otherwise only
   * «آخر تحقّق» moves. A redraw every tick took focus from the button a
   * merchant had reached and restarted the pulse before it finished once.
   */
  let drawnDedicated = '';
  const dedicatedKey = () => {
    const paidAt = session.dedicated?.joined === true ? undefined : session.dedicated?.server?.paidAt;
    const drawn = !['live', 'down'].includes(session.dedicated?.stage) && Number.isFinite(paidAt);
    const waited = drawn ? Math.floor((Date.now() - paidAt) / 60_000) : null;
    return JSON.stringify([session.dedicated ?? null, Boolean(session.whatsappOffer), mailState(), waited, session.domainSetup?.domain ?? null]);
  };
  function refreshDedicated() {
    const heard = view?.querySelector('.publish-heard');
    if (heard && dedicatedKey() === drawnDedicated) {
      heard.textContent = heardRow()?.textContent ?? '';
      return;
    }
    render();
  }

  let dedicatedTimer;
  async function watchDedicated() {
    clearInterval(dedicatedTimer);
    session.step = 'dedicated';
    const tick = async () => {
      // Asked while it is on offer, so it goes the moment the number is linked.
      if (options.whatsapp !== undefined && session.whatsappOffer !== null) {
        session.whatsappOffer = (await options.whatsapp.state().catch(() => undefined)) ?? null;
      }
      try {
        session.dedicated = await options.api(`/api/projects/${session.project.projectId}/dedicated`);
        session.heardAt = Date.now();
      } catch {
        // A missed tick is not a failed server; the next one asks again.
      }
      // Live with an outside domain: what its owner still has to add, found once and then followed.
      if (session.dedicated?.stage === 'live' && session.domainSetup === undefined) {
        session.domainSetup = (await findDomainSetup()) ?? null;
        followDomain();
      }
      if (dedicatedSettled(session.dedicated)) {
        clearInterval(dedicatedTimer);
        await options.refreshProjects();
      }
      if (session.step === 'dedicated') refreshDedicated();
    };
    await tick();
    if (!dedicatedSettled(session.dedicated)) dedicatedTimer = setInterval(() => void tick(), 8_000);
  }

  /**
   * A launch bought on one invoice, followed part by part — the server's
   * launch record, derived from what owns each part, so a refresh, a closed
   * tab or another device shows the same truth. A part that cannot be
   * delivered says so with what comes back to the merchant, and the rest goes
   * on without it.
   */
  const PART_TITLES = { domain: 'الدومين', server: 'الخادم الخاصّ', hosting: 'الباقة' };
  function partSaid(launch, part) {
    const domain = launch.address?.kind === 'new' ? launch.address.domain : '';
    const price = Number.isFinite(part.amount) ? options.money(part.amount) : '';
    const withServer = (launch.parts ?? []).some((item) => item.kind === 'server' && item.state !== 'refused' && item.state !== 'returned');
    const said = {
      domain: {
        'awaiting-payment': 'بانتظار إتمام الدفع',
        working: part.linking ? `سُجِّل ${domain} باسمك — نربطه بموقعك الآن` : `نسجّل ${domain} باسمك`,
        ready: part.handedOver ? `سُجِّل ${domain} باسمك — لم يُربط تلقائيًّا، وفريقنا يتابع ربطه`
          : part.unlinked ? `سُجِّل ${domain} باسمك — غير مربوطٍ بهذا الموقع. اربطه من «الدومينات» متى شئت` : `${domain} مسجَّلٌ باسمك`,
        refused: `تعذّر تسجيل ${domain} — نعيد إليك ثمنه كاملًا${price ? ` (${price})` : ''}${withServer ? '، وخادمك يُجهَّز بعنوان سويها' : ''}`,
        returned: `أعدنا إليك ثمن ${domain}${price ? ` (${price})` : ''}`,
        attention: `نتابع تسجيل ${domain} — فريقنا عليه، ولا تدفع مرّةً أخرى`,
      },
      server: {
        'awaiting-payment': 'بانتظار إتمام الدفع',
        working: launch.serverStage === 'publishing' ? 'ننشر موقعك على خادمك' : `نجهّز خادمك — ${setupSaid()}`,
        ready: 'خادمك يعمل، وموقعك عليه',
        refused: `أوقفنا تجهيز خادمك — نعيد إليك ثمن الخادم كاملًا${price ? ` (${price})` : ''}`,
        returned: `أعدنا إليك ثمن الخادم${price ? ` (${price})` : ''}`,
        attention: 'تأخّر تجهيز خادمك أكثر من المعتاد — فريقنا عليه، ولا تبدأ مدّتك قبل أن يعمل',
      },
      hosting: {
        'awaiting-payment': 'بانتظار إتمام الدفع',
        working: 'نفعّل باقتك',
        ready: 'فُعِّلت باقتك',
        refused: `نعيد إليك ثمن الباقة${price ? ` (${price})` : ''}`,
        returned: `أعدنا إليك ثمن الباقة${price ? ` (${price})` : ''}`,
        attention: 'وصلتنا دفعتك ولم تُفعَّل الباقة بعد — نُكملها، ولا تدفع مرّةً أخرى',
      },
    };
    return said[part.kind]?.[part.state] ?? '';
  }

  function launchContent() {
    const launch = session.launch ?? {};
    const state = launch.state ?? 'working';
    const content = node('section', 'publish-panel publish-progress-panel');
    const live = state === 'live' || state === 'partial';
    const warn = state === 'attention' || (launch.parts ?? []).some((part) => part.state === 'refused');
    const delivered = (launch.parts ?? []).filter((part) => part.state === 'ready').map((part) => PART_TITLES[part.kind]);
    const [title, lead] = state === 'live' ? ['موقعك يعمل', 'اكتمل كلّ ما دفعت له.']
      : state === 'returned' ? ['أعدنا إليك ما دفعت', `دُفعت هذه الفاتورة${Number.isFinite(launch.invoice?.amount) ? ` (${options.money(launch.invoice.amount)})` : ''} ثمّ أعدناها إليك كاملةً. اختر من جديد متى شئت.`]
        : state === 'ended' && launch.publishUnfinished === true
          ? ['لم يكتمل نشر موقعك تلقائيًّا', `${delivered.length > 0 ? `بقي لك: ${delivered.join('، ')}. ` : ''}باقتك مفعّلة — اضغط «اختر من جديد» ثمّ «نشر» لتنشره عليها الآن.`]
        : state === 'ended' ? ['انتهى هذا الإطلاق', `${delivered.length > 0 ? `بقي لك: ${delivered.join('، ')}. ` : ''}ما لم يكتمل نعيد إليك ثمنه كاملًا. انشر موقعك أو اختر من جديد متى شئت.`]
      : state === 'partial' ? ['موقعك يعمل', launchSettled(launch) ? 'ما لم يكتمل موضّحٌ أدناه مع خطوته التالية.' : 'ونُكمل الباقي تلقائيًّا — تجد حاله هنا من أيّ جهاز.']
        : state === 'attention' && launch.publishUnfinished === true ? ['نتحقق من نتيجة نشر موقعك', 'لم تتأكد نتيجة المحاولة السابقة بعد. نتابعها قبل السماح بمحاولة جديدة؛ لا تعِد النشر أو الدفع. يمكنك إغلاق الصفحة والعودة لمتابعتها.']
        : state === 'attention' ? ['نتابع إطلاق موقعك', 'توقّف جزءٌ منه لمراجعةٍ من فريقنا — لا يلزمك شيء، ولا تدفع مرّةً أخرى.']
          : state === 'awaiting-payment' && launch.invoice?.verificationPending === true ? ['نتحقق من طلب الدفع', 'لم تصلنا نتيجة مؤكدة من بوابة الدفع. نتابع العملية السابقة — لا تبدأ دفعة أخرى. يمكنك إغلاق الصفحة والعودة لمتابعتها.']
          : state === 'awaiting-payment' && launch.invoice?.expired === true ? ['انتهت صفحة الدفع', 'لم تُدفع في وقتها، ولم يُخصم منك شيء. ارجع إلى المراجعة واضغط الدفع من جديد.']
          : state === 'awaiting-payment' ? ['بانتظار إتمام الدفع', 'صفحة الدفع مفتوحة — أكملها، ولن تدفع مرّتين.']
            : state === 'draft' ? ['لم يكتمل الدفع', 'لم يُخصم منك شيء. ارجع إلى المراجعة واضغط الدفع من جديد.']
              // A shared plan whose space is still being made: the platform's two words, then «يعمل».
              : launch.hosting?.kind === 'shared' && ['preparing', 'installing', 'publishing'].includes(launch.serverStage)
                ? ['يُجهَّز موقعك', `ننشره تلقائيًّا حين يجهز — يمكنك إغلاق هذه الصفحة${mailState() === 'confirmed' ? ' ونراسلك حين يعمل' : ''}، وتجد حاله هنا من أيّ جهاز.`]
              : ['نجهّز إطلاق موقعك', `يمكنك إغلاق هذه الصفحة: نكمل كلّ شيءٍ تلقائيًّا${mailState() === 'confirmed' ? ' ونراسلك حين يعمل موقعك' : ''}، وتجد حاله هنا من أيّ جهاز.`];
    content.append(
      node('div', `publish-progress-mark${warn ? ' warn' : ''}`, live && !warn ? '✓' : warn ? '!' : ''),
      node('h3', '', title),
      node('p', 'publish-lead', lead),
    );
    const list = node('ol', 'publish-timeline publish-parts');
    for (const part of launch.parts ?? []) {
      const tone = part.state === 'ready' || part.state === 'returned' ? 'done'
        : part.state === 'refused' || part.state === 'attention' ? 'late'
          : part.state === 'working' ? 'active' : '';
      const item = node('li', tone);
      item.dataset.part = part.kind;
      item.dataset.state = part.state;
      const copy = node('div', 'publish-part-copy');
      copy.append(node('b', '', PART_TITLES[part.kind] ?? ''), node('small', '', partSaid(launch, part)));
      item.append(node('span', '', tone === 'done' ? '✓' : tone === 'late' ? '!' : ''), copy);
      list.append(item);
    }
    content.append(list);
    // One bill, and what of it comes back — said only over an invoice actually paid, never over an open or expired page.
    if (launch.invoice?.amount !== undefined && launch.invoice.state === 'paid' && launch.invoice.refundedAt === undefined) {
      const back = (launch.parts ?? []).filter((part) => part.state === 'refused' || part.state === 'returned')
        .reduce((sum, part) => sum + (part.amount ?? 0), 0);
      const bill = node('p', 'publish-launch-bill');
      bill.append(`دفعت ${options.money(launch.invoice.amount)} في فاتورةٍ واحدة`);
      if (back > 0) bill.append(` · يعود إليك ${options.money(back)}`);
      content.append(bill);
    }
    if (state === 'awaiting-payment' && launch.invoice?.verificationPending !== true && launch.invoice?.payUrl) {
      const pay = node('a', 'publish-live-link', 'أكمل الدفع');
      pay.href = launch.invoice.payUrl;
      content.append(pay);
    }
    const linking = domainLinkRow(launch.domainLink);
    if (linking) content.append(linking);
    if (!live && !['draft', 'ended', 'returned'].includes(state)) content.append(heardRow());
    if (live) {
      const url = options.liveUrlFor(session.project.projectId);
      if (url) {
        const link = node('a', 'publish-live-link', url);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener';
        content.append(link);
      }
    }
    if (state === 'draft' || state === 'ended' || state === 'returned'
      || (state === 'awaiting-payment' && launch.invoice?.verificationPending !== true && launch.invoice?.expired === true)) {
      const again = button(state === 'ended' || state === 'returned' ? 'اختر من جديد' : 'ارجع إلى المراجعة', 'primary');
      again.onclick = () => { session.step = state === 'ended' || state === 'returned' ? 'address' : 'review'; render(); };
      const actions = node('footer', 'publish-actions');
      actions.append(node('span', 'publish-actions-spacer'), again);
      content.append(actions);
    }
    return content;
  }

  let launchTimer;
  let launchCadence = 0;
  let drawnLaunch = '';
  async function watchLaunch() {
    clearInterval(launchTimer);
    session.step = 'launch';
    const mine = session;
    const tick = async () => {
      if (session !== mine) {
        clearInterval(launchTimer);
        return;
      }
      try {
        const answer = await options.api(`/api/projects/${session.project.projectId}/launch`);
        if (answer.launch) session.launch = answer.launch;
        session.heardAt = Date.now();
      } catch {
        // A missed tick is not a failed launch; the next one asks again.
      }
      const launch = session.launch;
      /**
       * A paid plan applied is published by the platform itself
       * (`advanceLaunch`), so the page may be closed as it says. ⚠️ It was
       * published from this page, and a merchant who closed it as told waited
       * for nothing (review, 2026-10-01). This page only follows.
       */
      /**
       * Settled is asked again, slowly — never frozen: a snapshot that read
       * settled a moment early (a publish waiting its turn) is followed back
       * to what it became. ⚠️ It stopped asking, and «انتهى» stayed on the
       * screen over a site that went live (review, 2026-10-01).
       */
      const cadence = launchSettled(launch) ? 60_000 : 8_000;
      if (cadence !== launchCadence && session.step === 'launch') {
        clearInterval(launchTimer);
        launchCadence = cadence;
        launchTimer = setInterval(() => void tick(), cadence);
      }
      if (session.step !== 'launch') {
        clearInterval(launchTimer);
        return;
      }
      const key = JSON.stringify([launch ?? null, mailState()]);
      if (key === drawnLaunch && view?.querySelector('.publish-heard')) {
        view.querySelector('.publish-heard').textContent = heardRow()?.textContent ?? '';
        return;
      }
      drawnLaunch = key;
      render();
    };
    launchCadence = 0;
    await tick();
  }

  /** The price of the chosen term — one reader for the cards and the bill, so they cannot disagree. */
  function termPrice(plan) {
    if (plan?.dedicated) return plan.server.prices?.[session.term] ?? plan.server.priceUsdMonthly;
    return session.term === 'month'
      ? plan.priceMonthUsd
      : session.term === 'half-year' ? plan.priceHalfYearUsd : plan.priceYearUsd;
  }

  function termLabel() {
    return session.term === 'month' ? 'شهر، يُجدَّد شهريًّا' : session.term === 'half-year' ? 'ستّة أشهر' : 'سنة';
  }

  function summary() {
    const aside = node('aside', 'publish-summary');
    aside.append(node('h3', '', 'ملخص النشر'));
    const facts = node('dl', 'publish-facts');
    const add = (label, value, own = false) => {
      const said = node('dd', '', value);
      if (own) said.setAttribute('translate', 'no');
      facts.append(node('dt', '', label), said);
    };
    const plan = selectedPlan();
    add('المشروع', session.project.name, true);
    add('العنوان', selectedAddress());
    add('الاستضافة', plan?.label ?? 'الباقة الحالية');
    if (plan?.dedicated || plan?.seatOn) add('مساحة الموقع', sizeLabel(session.seatSize));
    if (paidTerm(plan)) add('المدّة', termLabel());
    add('البيانات', databaseLabel());
    // What the switch costs, as the last release onto this hosting said — never guessed here.
    const pauses = session.project.release?.pausesAtSwitch;
    add('العملية', !session.project.publishedAt ? 'أول نشر'
      : pauses === true ? 'تحديثٌ يتوقّف فيه الموقع ثوانيَ عند التحويل فقط' : pauses === false ? 'تحديث بلا توقف' : 'تحديث');
    aside.append(facts);
    if (session.project.publishedAt) {
      aside.append(node('p', 'publish-safe-note', 'لا يبدأ استبدال النسخة الحالية قبل اكتمال بناء النسخة الجديدة.'));
    }
    return aside;
  }

  function shell(content, footer) {
    const root = ensureView();
    root.replaceChildren();
    root.classList.toggle('hidden', concealed);
    root.append(header());
    const body = node('div', 'publish-flow-body');
    const main = node('main', 'publish-flow-main');
    main.append(navigation(), content);
    if (footer) main.append(footer);
    body.append(main, summary());
    root.append(body);
    if (!concealed && !root.contains(document.activeElement)) {
      const heading = root.querySelector('h2');
      heading.tabIndex = -1;
      heading.focus();
    }
  }

  function choice(title, detail, selected) {
    const card = button('', `publish-choice${selected ? ' selected' : ''}`);
    const mark = node('span', 'publish-choice-mark', selected ? '✓' : '');
    const copy = node('span', 'publish-choice-copy');
    copy.append(node('b', '', title), node('small', '', detail));
    card.append(mark, copy);
    return card;
  }

  /**
   * The step's actions. The forward press answers in the same frame — its
   * working words, busy, and deaf to a second press — for as long as what it
   * started runs (`next.working`, `next.slow` after ten seconds). Busy, not
   * `disabled`: a disabled button drops focus on a phone, and its words are
   * never read out.
   */
  function footer(back, next, disabled = false) {
    const actions = node('footer', 'publish-actions');
    if (back) {
      const previous = button('رجوع');
      previous.onclick = () => {
        if (actions.getAttribute('aria-busy') === 'true') return;
        back();
      };
      actions.append(previous);
    } else {
      actions.append(node('span', 'publish-actions-spacer'));
    }
    const forward = button(next.label, 'primary');
    forward.disabled = disabled;
    forward.onclick = async () => {
      if (forward.getAttribute('aria-busy') === 'true') return;
      forward.setAttribute('aria-busy', 'true');
      forward.setAttribute('aria-disabled', 'true');
      actions.setAttribute('aria-busy', 'true');
      forward.textContent = next.working ?? 'لحظة…';
      const slow = next.slow === undefined ? undefined : setTimeout(() => { forward.textContent = next.slow; }, 10_000);
      let leaving = false;
      try {
        leaving = (await next.run()) === LEAVING;
      } finally {
        clearTimeout(slow);
        // Leaving for the payment page: it stays busy until the page goes — a press then would be a second checkout.
        if (!leaving) {
          // Drawn again by what it started, most often; if not, it answers once more.
          forward.removeAttribute('aria-busy');
          forward.removeAttribute('aria-disabled');
          actions.removeAttribute('aria-busy');
          forward.textContent = next.label;
        }
      }
    };
    actions.append(forward);
    return actions;
  }

  /** A registrar's money, as the rest of the flow writes money. */
  function domainMoney(amount) {
    if (!amount) return '—';
    const value = amount.amountMinor / 100;
    return amount.currency === 'USD' ? options.money(value) : `${value.toFixed(2)} ${amount.currency}`;
  }

  /**
   * A new name, bought inside the flow: searched, chosen and priced here, and
   * paid with the hosting on one invoice. ⚠️ «شراء دومين جديد» closed the flow
   * and opened the domains console with a payment of its own, and the merchant
   * came back to publish by hand (audit, 2026-09-30). The search is the
   * console's own (`/api/domains/search`), grouped the same way — taken, not
   * checked now, not sold here — and the owner's details are asked inline,
   * only when the registrar needs them and the account has none.
   */
  function newDomainBlock() {
    const buying = session.newDomain ??= {};
    const wrap = node('div', 'publish-new-domain');
    if (buying.order) {
      const chosen = node('div', 'dom-result best publish-domain-chosen');
      const name = node('div', 'dom-name');
      name.append(ltr('bdi', 'dom-domain', buying.order.domain), node('span', 'dom-tag', 'اخترته'));
      const price = node('div', 'dom-price');
      const renew = buying.chosen?.renewalPrice;
      price.append(
        node('strong', '', domainMoney(buying.order.amount)),
        node('small', renew && renew.amountMinor !== buying.order.amount?.amountMinor ? 'dom-renew' : '',
          renew && renew.amountMinor !== buying.order.amount?.amountMinor ? `السنة الأولى · ثمّ ${domainMoney(renew)}` : 'في السنة'),
      );
      const change = button('غيّر');
      change.onclick = () => {
        session.newDomain = { query: buying.query };
        render();
      };
      chosen.append(name, price, change);
      wrap.append(chosen, node('p', 'publish-hint', 'يُسجَّل باسمك بعد الدفع. ننشر موقعك أوّلًا بعنوان سويها، ونربط الدومين به تلقائيًّا فور تسجيله.'));
      return wrap;
    }
    // A name is bought by a proved address only — its yearly reminders go nowhere else (`unproved('domain')`).
    if (mailState() === 'unconfirmed') {
      wrap.append(confirmMailRow('أكّده قبل شراء دومين: عليه نذكّرك قبل انتهائه كلّ سنة، فلا يضيع منك'));
      return wrap;
    }
    if (buying.owner) {
      wrap.append(node('p', 'publish-hint', `لتسجيل ${buying.chosen?.domain ?? 'الدومين'} يطلب المسجّل بيانات مالكٍ حقيقيّة. تُحفظ مشفّرةً لكلّ دومينٍ تشتريه لاحقًا، فلا تُطلب مرّةً أخرى.`));
      wrap.append(domainOwnerForm({
        previous: session.contactProfile?.contact,
        accountEmail: options.accountEmail,
        save: async (body) => (await options.api('/api/domains/contact', { method: 'PUT', body })).profile,
        onSaved: async (profile) => {
          session.contactProfile = profile;
          buying.owner = false;
          await quoteDomain(buying.chosen);
        },
      }));
      const back = button('رجوع إلى النتائج', 'publish-link');
      back.onclick = () => { buying.owner = false; render(); };
      wrap.append(back);
      return wrap;
    }
    const form = node('form', 'dom-search-form');
    const input = node('input');
    input.type = 'search';
    input.placeholder = 'اكتب اسمًا لموقعك، مثل: masrofi';
    input.autocomplete = 'off';
    input.autocapitalize = 'off';
    input.spellcheck = false;
    input.dir = 'ltr';
    input.value = buying.query ?? '';
    input.setAttribute('aria-label', 'ابحث عن دومين');
    input.oninput = () => { buying.query = input.value; };
    const submit = button(buying.searching ? 'يبحث…' : 'ابحث', 'primary');
    submit.type = 'submit';
    if (buying.searching) submit.setAttribute('aria-busy', 'true');
    form.append(input, submit);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (buying.searching) return;
      if (!name) {
        buying.error = 'اكتب اسمًا لنبحث عنه.';
        render();
        return;
      }
      Object.assign(buying, { query: name, searching: true, error: undefined, results: undefined });
      render();
      try {
        const answer = await options.api('/api/domains/search', { method: 'POST', body: { domain: name } });
        buying.results = answer.results ?? [];
      } catch (error) {
        buying.error = error.message ?? 'تعذّر البحث الآن — أعد المحاولة.';
      }
      buying.searching = false;
      if (session.addressMode === 'buy' && session.step === 'address') render();
    };
    wrap.append(form, node('p', 'dom-hint', 'حروفٌ إنجليزيّة وأرقام وشرطة فقط — نعرض لك الامتدادات المتاحة وأسعارها.'));
    if (buying.error) wrap.append(node('p', 'publish-warning', buying.error));
    if (buying.quoting) wrap.append(node('p', 'publish-hint', `نحضّر سعر ${buying.quoting}…`));
    const results = buying.results;
    if (results) {
      const offered = results.filter((result) => result.purchasable);
      const taken = results.filter((result) => !result.purchasable && result.notOffered === undefined);
      const unchecked = results.filter((result) => !result.purchasable && result.notOffered === 'unchecked');
      const unserved = results.filter((result) => !result.purchasable && result.notOffered === 'unserved');
      const list = node('div', 'dom-results');
      if (offered.length === 0) {
        list.append(node('p', 'dom-none', taken.length === results.length
          ? 'كلّ هذه الامتدادات محجوزة. جرّب اسمًا آخر، أو أضف إليه كلمةً مثل app أو kw.'
          : unchecked.length > 0
            ? 'تعذّر التحقّق من بعض الامتدادات الآن — أعد البحث بعد قليل.'
            : 'لا متاح عندنا من هذه الامتدادات الآن — جرّب اسمًا آخر.'));
      }
      offered.forEach((result, index) => {
        const row = node('div', `dom-result${index === 0 ? ' best' : ''}`);
        const name = node('div', 'dom-name');
        name.append(ltr('bdi', 'dom-domain', result.domain), node('span', 'dom-tag', index === 0 ? 'متاح · الأنسب' : 'متاح'));
        const price = node('div', 'dom-price');
        if (result.price) {
          const renew = result.renewalPrice;
          const same = !renew || renew.amountMinor === result.price.amountMinor;
          price.append(node('strong', '', domainMoney(result.price)), node('small', same ? '' : 'dom-renew', same ? 'في السنة' : `السنة الأولى · ثمّ ${domainMoney(renew)}`));
        }
        const pick = button('اختر', index === 0 ? 'primary' : 'bordered');
        pick.disabled = Boolean(buying.quoting);
        pick.onclick = () => void chooseDomain(result);
        row.append(name, price, pick);
        list.append(row);
      });
      for (const [said, group] of [['محجوز: ', taken], ['تعذّر التحقّق الآن: ', unchecked], ['غير متاح عندنا: ', unserved]]) {
        if (group.length === 0) continue;
        // Struck through only where taken: a name not checked now, or not sold here, may well be free.
        const names = node('p', group === taken ? 'dom-taken' : 'dom-taken publish-not-offered');
        names.append(said);
        group.forEach((result, index) => {
          if (index > 0) names.append('، ');
          names.append(ltr('bdi', '', result.domain));
        });
        list.append(names);
      }
      wrap.append(list);
    }
    return wrap;
  }

  /** A name chosen: its owner's details first, only if the registrar needs them and none are kept. */
  async function chooseDomain(result) {
    const buying = session.newDomain ??= {};
    buying.chosen = result;
    if (result.contactRequired && !session.contactProfile) {
      buying.owner = true;
      render();
      return;
    }
    await quoteDomain(result);
  }

  /** Its price held for this launch — the registrar's quote, a quarter of an hour, renewed at review if it ran out. */
  async function quoteDomain(result) {
    const buying = session.newDomain ??= {};
    buying.quoting = result.domain;
    buying.error = undefined;
    render();
    try {
      const answer = await options.api('/api/domains/quote', {
        method: 'POST',
        body: { domain: result.domain, years: 1, autoRenew: result.operatorRenewal !== true },
      });
      buying.order = answer.order;
      buying.chosen = result;
    } catch (error) {
      buying.error = error.message ?? 'تعذّر تحضير السعر الآن — أعد المحاولة.';
    }
    buying.quoting = undefined;
    if (session.step === 'address') render();
  }

  /**
   * The name's price, still held when the merchant pays: a quote that ran out
   * while they read is asked again — the same price goes on, and a changed one
   * is shown for them to accept, never charged unseen.
   */
  async function freshDomainOrder() {
    const order = session.newDomain?.order;
    // Held by this launch's own invoice already: its price is that invoice's, and nothing is asked again.
    if (session.addressMode !== 'buy' || !order) return true;
    if (!session.domainNeedsQuote && (order.state === 'payment-pending'
      || !Number.isFinite(order.quoteExpiresAt) || Date.now() < order.quoteExpiresAt - 30_000)) return true;
    let answer;
    try {
      answer = await options.api('/api/domains/quote', {
        method: 'POST',
        body: { domain: order.domain, years: 1, autoRenew: session.newDomain.chosen?.operatorRenewal !== true },
      });
    } catch (error) {
      // Refused because a page of this launch already holds the name: that page is the price — the checkout decides.
      if (error?.status === 409) return true;
      throw error;
    }
    const moved = answer.order?.amount?.amountMinor !== order.amount?.amountMinor;
    session.newDomain.order = answer.order;
    session.domainNeedsQuote = false;
    return !moved;
  }

  function renderAddress() {
    const roads = domainRoads();
    // A draft kept from before a road closed must not reopen it.
    if (session.addressMode === 'buy' && !roads.buy || session.addressMode === 'external' && !roads.connectExternal) {
      session.addressMode = 'platform';
    }
    const content = node('section', 'publish-panel');
    content.append(
      node('h3', '', 'اختر عنوان الموقع'),
      node('p', 'publish-lead', 'اختر العنوان الذي سيصل منه الزوار إلى هذه النسخة.'),
    );
    // What is live and what is safe, where a published site's owner lands first.
    for (const row of [rollbackRow(), lastCopyRow(session.dedicated?.lastCopyAt)]) if (row) content.append(row);
    const choices = node('div', 'publish-choice-grid');
    const platform = choice('عنوان سويها', session.slugInfo?.url ?? 'عنوان مجاني جاهز للنشر', session.addressMode === 'platform');
    platform.onclick = () => {
      session.addressMode = 'platform';
      render();
    };
    choices.append(platform);
    const activeOwned = (session.domainView?.domains ?? [])
      .filter((domain) => domain.state === 'active' && domain.dnsState === 'active');
    if (session.domainView !== undefined) {
      const owned = choice(
        'دومين من حسابي',
        roads.connectOwned && activeOwned.length > 0 ? `${String(activeOwned.length)} جاهز للربط`
          : roads.connectOwned ? 'لا يوجد دومين جاهز بعد' : 'اربط دومينًا اشتريته من هنا',
        session.addressMode === 'owned',
      );
      owned.disabled = activeOwned.length === 0 || !roads.connectOwned;
      owned.onclick = () => {
        session.addressMode = 'owned';
        session.ownedDomainId ??= activeOwned[0]?.id;
        render();
      };
      choices.append(owned);

      if (session.domainView.registrationEnabled === true) {
        const buy = choice('شراء دومين جديد', 'ابحث واختر — يُدفع مع استضافتك في فاتورةٍ واحدة', roads.buy && session.addressMode === 'buy');
        buy.disabled = !roads.buy;
        buy.onclick = () => {
          session.addressMode = 'buy';
          session.newDomain ??= {};
          render();
        };
        choices.append(buy);
      }
    }
    if (session.plans.domain?.enabled === true) {
      const external = choice('دومين من مزود آخر', 'اربط دومينًا تملكه خارج سويها', session.addressMode === 'external');
      // ⚠️ Offered to everyone, it dead-ended at the hosting step with no plan to carry it (audit, 2026-09-30).
      external.disabled = !roads.connectExternal;
      external.onclick = () => {
        session.addressMode = 'external';
        render();
      };
      choices.append(external);
    }
    content.append(choices);
    /**
     * Why the roads to a domain are closed, said once under them — ⚠️ it was
     * repeated on each of three faded cards, the one line that mattered the
     * hardest to read (review, 2026-09-30).
     */
    const closedHere = choices.querySelector('.publish-choice:disabled') !== null && roads.reason
      && (!roads.buy || !roads.connectExternal || !roads.connectOwned);
    if (closedHere) content.append(node('p', 'publish-road-reason', roads.reason));

    if (session.addressMode === 'external') {
      const field = inputField('النطاق', session.customDomain, 'example.com');
      field.input.oninput = () => {
        session.customDomain = field.input.value.trim();
        const valid = DOMAIN_RE.test(session.customDomain);
        field.wrap.classList.toggle('invalid', session.customDomain.length > 0 && !valid);
        content.querySelector('.publish-actions .primary')?.toggleAttribute('disabled', !valid);
      };
      content.append(field.wrap);
    } else if (session.addressMode === 'owned') {
      const field = node('label', 'publish-field');
      field.append(node('span', '', 'الدومين'));
      const select = node('select');
      select.dir = 'ltr';
      for (const domain of activeOwned) {
        const option = node('option', '', domain.display ?? domain.domain);
        option.value = domain.id;
        option.selected = domain.id === session.ownedDomainId;
        select.append(option);
      }
      select.onchange = () => { session.ownedDomainId = select.value; render(); };
      field.append(select);
      content.append(field);
    } else if (session.addressMode === 'buy') {
      content.append(newDomainBlock());
    } else {
      const field = inputField('اسم العنوان', session.slug, 'my-business');
      const status = node('div', 'publish-field-status', session.slugInfo?.message ?? '');
      field.input.oninput = () => {
        session.slug = field.input.value.trim();
        session.slugReady = false;
        status.textContent = 'يُفحص الاسم…';
        status.className = 'publish-field-status waiting';
        content.querySelector('.publish-actions .primary')?.setAttribute('disabled', '');
        clearTimeout(slugTimer);
        slugTimer = setTimeout(() => void checkSlug(field.input, status), 350);
      };
      content.append(field.wrap, status);
    }

    const disabled = session.addressMode === 'external'
      ? !DOMAIN_RE.test(session.customDomain)
      : session.addressMode === 'owned'
        ? !session.ownedDomainId
        : session.addressMode === 'buy'
          ? !session.newDomain?.order
          : !session.slugReady;
    content.append(footer(undefined, { label: 'التالي: الاستضافة', run: () => { session.step = 'hosting'; render(); } }, disabled));
    shell(content);
  }

  async function checkSlug(field, status) {
    const stamp = ++slugCheck;
    if (!session.slug) {
      status.textContent = 'اكتب اسمًا للعنوان';
      status.className = 'publish-field-status bad';
      return;
    }
    try {
      const answer = await options.api(`/api/projects/${session.project.projectId}/slug?name=${encodeURIComponent(session.slug)}`);
      if (stamp !== slugCheck) return;
      session.slugInfo = answer;
      session.slugReady = answer.available === true;
      status.textContent = answer.available ? (answer.mine ? 'هذا عنوانك الحالي' : 'الاسم متاح') : (answer.message ?? 'الاسم غير متاح');
      status.className = `publish-field-status ${answer.available ? 'ok' : 'bad'}`;
      const next = ensureView().querySelector('.publish-actions .primary');
      if (next) next.disabled = !session.slugReady;
      if (answer.url) field.setAttribute('aria-description', answer.url);
    } catch (error) {
      if (stamp !== slugCheck) return;
      session.slugReady = false;
      status.textContent = error.message;
      status.className = 'publish-field-status bad';
    }
  }

  /**
   * The room this site takes on its server, folded: most sites never need
   * more than the ordinary one, and the choice is there for those that do.
   */
  function siteSizeChoice() {
    const fold = node('details', 'publish-site-size');
    fold.open = session.seatSize !== 'standard';
    fold.append(node('summary', '', `مساحة الموقع على الخادم: ${sizeLabel(session.seatSize)}`));
    const row = node('div', 'publish-sizes');
    row.setAttribute('role', 'radiogroup');
    siteSizes().forEach(([id, label, detail]) => {
      const option = node('button', `publish-size${session.seatSize === id ? ' on' : ''}`);
      option.type = 'button';
      option.setAttribute('role', 'radio');
      option.setAttribute('aria-checked', String(session.seatSize === id));
      option.append(node('b', '', label), node('small', '', detail));
      option.onclick = () => {
        session.seatSize = id;
        render();
      };
      row.append(option);
    });
    fold.append(row);
    return fold;
  }

  function renderHosting() {
    const content = node('section', 'publish-panel');
    content.append(...(session.plans.current === ON_OWN_SERVER.id
      ? [node('h3', '', 'الاستضافة'), node('p', 'publish-lead', 'موقعك على خادمه الخاصّ، والتحديث يُنشر عليه مباشرةً.')]
      : [
          node('h3', '', 'اختر مستوى التشغيل'),
          node('p', 'publish-lead', 'يمكن تغيير الباقة لاحقًا. إعادة النشر تطبق موارد الباقة الجديدة على النسخة الحية.'),
        ]));
    /**
     * The term first, because it changes every price below it. The year is
     * first and marked, because it is the deal; the month is there for the
     * merchant who will not commit, at the price that pays for twelve fees.
     */
    const TERMS = [
      ['year', 'سنويّ', 'الأوفر'],
      ['half-year', '٦ أشهر', ''],
      ['month', 'شهريّ', ''],
    ];
    const termBar = node('div', 'publish-terms');
    termBar.setAttribute('role', 'radiogroup');
    TERMS.forEach(([id, label, badge]) => {
      const button = node('button', `publish-term${session.term === id ? ' on' : ''}`);
      button.type = 'button';
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', String(session.term === id));
      button.append(node('span', '', label));
      if (badge) button.append(node('small', '', badge));
      button.onclick = () => {
        session.term = id;
        render();
      };
      termBar.append(button);
    });
    const onOwnServer = session.plans.current === ON_OWN_SERVER.id;
    /**
     * A term is picked only where something is sold by one. ⚠️ With the free
     * card alone on the screen, «سنويّ · ٦ أشهر · شهريّ» asked a choice that
     * changed nothing (audit, 2026-09-30).
     */
    const paidOnSale = Boolean((session.plans.plans ?? []).some((plan) => plan.priceYearUsd > 0
      && (plan.id === session.plans.current || plan.action !== 'unavailable')))
      || ((session.serverCatalog?.plans ?? []).length > 0 && session.dedicated?.sellable === true);
    // A site on its own server buys nothing here: no term to pick.
    if (!onOwnServer && paidOnSale) content.append(termBar);
    const per = session.term === 'month' ? 'شهريًّا' : session.term === 'half-year' ? 'لستّة أشهر' : 'سنويًّا';
    /**
     * Free to try, on the platform — and, where the deployment sells private
     * servers, every paid choice a server of the site's own. Which shared
     * tiers are still sold to this project is the platform's answer (`action`),
     * not this page's: where servers are sold it closes them to a site that
     * never bought one, and a site already on one keeps publishing on it.
     */
    const current = session.plans.current;
    // The shared pool live: its plans are the way to publish — said once, above them.
    const pooled = session.plans.freeOffered === false;
    if (!onOwnServer && pooled && !session.plans.sharedClosed) {
      content.append(node('p', 'publish-pool-head', 'اختر باقةً لنشر موقعك — يعمل دائمًا، وقد يستغرق تجهيزه أوّل مرّة بعض الوقت'));
    }
    const plans = node('div', 'publish-plan-grid');
    (session.plans.plans ?? []).forEach((plan) => {
      // Leaving its own server is not a publish choice: its data lives there.
      const shown = !onOwnServer && (plan.priceYearUsd === 0 || plan.id === current || plan.action !== 'unavailable');
      if (!shown) return;
      const selected = plan.id === session.planId;
      const renewing = plan.id === lapsedPlan()?.id;
      const card = choice(
        plan.priceYearUsd === 0 ? `${plan.label} · للتجربة` : plan.label,
        plan.priceYearUsd === 0 ? 'مجّاني — ينام حين لا يُزار'
          : `${renewing ? 'انتهت مدّتها — جدّدها · ' : ''}${options.money(termPrice(plan))} ${per}`,
        selected,
      );
      card.classList.add('publish-plan');
      if (plan.id === current) card.append(node('span', 'publish-current', 'الحالية'));
      // What each gives a merchant: visitors, space, transfer — and, where it carries one, a domain of their own.
      const lines = [...(plan.includes ?? []).slice(0, 3), ...(pooled && plan.customDomain ? ['ربط نطاقٍ تملكه'] : [])];
      card.querySelector('.publish-choice-copy')?.append(planLines(lines));
      card.onclick = () => {
        session.planId = plan.id;
        render();
      };
      plans.append(card);
    });
    content.append(plans);
    // No room in the shared pool now: said before any payment, in its one sentence — never a free card, never «soon».
    if (!onOwnServer && session.plans.sharedClosed) {
      content.append(node('p', 'publish-dedicated-note publish-closed', session.plans.sharedClosed));
    } else if (!onOwnServer && !pooled && session.plans.paidShared === false && session.plans.privateServers !== true) {
      // Paid tiers not sold here yet: said, so a lone free card is not a mystery.
      content.append(node('p', 'publish-dedicated-note publish-soon', 'الباقات المدفوعة تُفتح قريبًا — انشر موقعك الآن مجّانًا، ويبقى لك كما هو حين تُفتح.'));
    }

    const serverPlans = session.serverCatalog?.plans ?? [];
    if (onOwnServer) {
      content.append(dedicatedStanding());
    } else if (serverPlans.length > 0 && session.dedicated?.sellable === true) {
      if (session.dedicated?.available !== true && session.dedicated?.refusal) {
        content.append(node('p', 'publish-dedicated-note', session.dedicated.refusal));
      }
      content.append(siteSizeChoice());
      const owned = session.dedicated?.owned ?? [];
      if (owned.length > 0) {
        content.append(node('h4', 'publish-owned-head', 'خوادمك'));
        const mine = node('div', 'publish-plan-grid publish-owned');
        owned.forEach((server) => {
          const id = `seat:${server.id}`;
          const refused = seatRefusal(server);
          const count = server.sites?.length ?? 0;
          const room = count + (server.left?.standard ?? 0);
          const card = choice(
            `خادم «${server.name}» · ${new Intl.NumberFormat(UI_LOCALE).format(count)} من ${new Intl.NumberFormat(UI_LOCALE).format(room)} مواقع`,
            refused ?? 'انشره عليه — بلا تكلفةٍ إضافيّة',
            session.planId === id,
          );
          card.classList.add('publish-plan', 'publish-server');
          card.disabled = refused !== undefined || session.dedicated?.available !== true;
          card.onclick = () => {
            if (card.disabled) return;
            session.planId = id;
            render();
          };
          mine.append(card);
        });
        content.append(mine);
      }
      const head = node('div', 'publish-dedicated-head');
      // The platform's one story of a site server (`SERVER_STORY`) — the plans sheet and the servers tab read the same.
      const story = session.serverCatalog?.story?.site;
      head.append(node('h4', '', owned.length > 0 ? 'أو خادمٌ خاصٌّ جديد' : story?.title ?? 'خادمٌ خاصّ لمواقعك'));
      if (story?.lead) head.append(node('p', '', story.lead));
      content.append(head);
      [
        ['economy', 'اقتصاديّة'],
        ['advanced', 'متقدّمة'],
      ].forEach(([tier, title]) => {
        const sizes = serverPlans.filter((plan) => (plan.tier ?? 'economy') === tier);
        if (sizes.length === 0) return;
        content.append(node('p', 'publish-tier', title));
        const grid = node('div', 'publish-plan-grid');
        sizes.forEach((size) => {
          const selected = size.id === session.planId;
          const price = size.prices?.[session.term] ?? size.priceUsdMonthly;
          const card = choice(size.name, `${options.money(price)} ${per}`, selected);
          card.classList.add('publish-plan', 'publish-server');
          if (size.recommended) card.append(node('span', 'publish-current', 'الأنسب للبدء'));
          const copy = card.querySelector('.publish-choice-copy');
          copy?.append(planLines([`${size.cpuCores} أنوية`, `${size.ramGb} ج.ب ذاكرة`, `${size.diskGb} ج.ب ${size.diskType}`]));
          const holds = size.holds?.standard;
          if (holds !== undefined) copy?.append(node('span', 'publish-plan-holds', `يتّسع ${sitesSaid(holds)} بالحجم العاديّ`));
          // The chosen room does not fit a server this small.
          const fits = (size.holds?.[session.seatSize] ?? 1) > 0;
          if (!fits) copy?.append(node('span', 'publish-plan-lines', 'لا يتّسع لموقعٍ بهذه المساحة'));
          card.disabled = session.dedicated?.available !== true || !fits;
          card.onclick = () => {
            if (card.disabled) return;
            session.planId = size.id;
            render();
          };
          grid.append(card);
        });
        content.append(grid);
      });
    }
    const data = node('div', 'publish-data-row');
    const dataCopy = node('div');
    dataCopy.append(node('b', '', 'قاعدة البيانات'), node('span', '', databaseLabel()));
    const databaseState = session.project.release?.target?.database?.kind;
    data.append(node('span', 'publish-data-icon', 'DB'), dataCopy, node('strong', '', databaseState === 'managed'
      ? 'متصلة'
      : databaseState === 'provisioning'
        ? 'قيد التجهيز'
        : databaseState === 'embedded'
          ? 'محلية'
          : databaseState === 'none'
            ? 'غير مطلوبة'
            : 'تُحسم عند النشر'));
    content.append(data);

    const plan = selectedPlan();
    let warning;
    // The one rule's sentence (`domainRoads`): a plan on sale that carries the domain, not chosen yet.
    if (session.addressMode !== 'platform' && plan?.customDomain !== true) {
      warning = node('p', 'publish-warning', `${domainRoads().needsPlan ?? 'اختر باقةً تدعم الدومين'} — الدومين الذي اخترته يعمل مع الباقات المدفوعة والخوادم الخاصّة.`);
      content.append(warning);
    }
    const decision = planDecision();
    if (decision.held) {
      content.append(node('p', 'publish-warning', 'وصلتنا دفعةٌ لاستضافة هذا الموقع ولم نُكملها بعد — لا تدفع مرّةً أخرى. انشر على باقتك الحالية حتّى نُكملها لك أو نعيد إليك المبلغ.'));
    } else if (plan?.action === 'schedule-downgrade') {
      content.append(node('p', 'publish-warning', 'تخفيض الباقة يُجدول عند نهاية المدة المدفوعة من إعدادات الاستضافة. اختر باقتك الحالية لنشر التعديلات الآن.'));
    } else if (plan?.action === 'contact-support') {
      content.append(node('p', 'publish-warning', 'الاستضافة معلّقة بقرار إداري. تواصل مع الدعم قبل الدفع أو إعادة النشر.'));
    } else if (decision.blocked && plan?.priceYearUsd === 0 && lapsedPlan() !== undefined) {
      /**
       * ⚠️ A paid site whose term ran out read «تعذّر تحديد أهلية الباقة الآن»
       * on the free card — a fault it did not have (audit, 2026-09-30). Its way
       * on is its own plan, renewed.
       */
      const lapsed = lapsedPlan();
      const row = node('p', 'publish-warning');
      row.append(`انتهت مدّة باقتك «${lapsed.label}». جدّد باقتك لتنشر موقعك عليها من جديد. `);
      const renew = button('جدّد باقتك', 'publish-link');
      renew.onclick = () => {
        session.planId = lapsed.id;
        render();
      };
      row.append(renew);
      content.append(row);
    } else if (decision.blocked && (plan?.action === undefined || plan.action === 'unavailable') && !session.plans.sharedClosed) {
      // No room in the shared hosting is said once above, in its own sentence — not as a failure to read the plan.
      content.append(node('p', 'publish-warning', 'تعذّر تحديد أهلية الباقة الآن. أعد فتح شاشة النشر وحدّث المشروع.'));
    }
    const blocked = decision.blocked
      || session.addressMode !== 'platform' && plan?.customDomain !== true;
    content.append(footer(
      () => { session.step = 'address'; render(); },
      { label: 'التالي: المراجعة', working: 'نحفظ اختيارك…', run: () => toReview() },
      blocked,
    ));
    shell(content);
  }

  /**
   * The one bill of a launch: a line for each thing it buys — the new name,
   * the server or the paid plan — and the total, paid once. Prices from the
   * same catalogue the cards read; the server computes its own at checkout
   * and never reads these.
   */
  function billLines() {
    const plan = selectedPlan();
    return purchases().map((kind) => {
      if (kind === 'domain') {
        const order = session.newDomain?.order;
        return { kind, label: `الدومين ${order?.domain ?? ''} · سنة`, amount: (order?.amount?.amountMinor ?? 0) / 100, money: domainMoney(order?.amount) };
      }
      const amount = termPrice(plan);
      const label = kind === 'server'
        ? `${plan?.server?.name ? `خادمٌ خاصّ · ${plan.server.name}` : 'خادمٌ خاصّ'} · ${termLabel()}`
        : `باقة «${plan?.label ?? ''}» · ${termLabel()}`;
      return { kind, label, amount, money: options.money(amount) };
    });
  }

  /** What happens once it is paid — promised before the money, only what the platform does. */
  function afterPaying() {
    const kinds = purchases();
    const domain = kinds.includes('domain');
    if (domain && kinds.includes('server')) {
      return `بعد الدفع نسجّل دومينك، ونجهّز خادمك (${setupSaid()}) وننشر موقعك عليه بعنوان سويها، ثمّ نربط الدومين به تلقائيًّا. إن تعذّر جزءٌ أعدنا إليك ثمنه وحده، وبقي الآخر لك.`;
    }
    if (domain && kinds.includes('hosting')) {
      return 'بعد الدفع نفعّل باقتك وننشر موقعك بعنوان سويها، ونسجّل دومينك ونربطه به تلقائيًّا فور تسجيله. إن تعذّر تسجيل الدومين أعدنا إليك ثمنه وحده.';
    }
    if (domain) return 'بعد الدفع نسجّل دومينك وننشر موقعك، ونربط الدومين به تلقائيًّا فور تسجيله.';
    return undefined;
  }

  /** The code as the merchant wrote it, or nothing — the one thing the press sends about the money. */
  function typedCode() {
    const typed = (session.code ?? '').trim();
    return typed === '' || heldCheckout() ? undefined : typed;
  }

  /** A persisted offer stays its own bill until the server lets it go. */
  function heldCheckout() {
    const invoice = session.launch?.invoice;
    return invoice?.state === 'created'
      && (invoice.preInvoice || invoice.verificationPending === true || openInvoice()) ? invoice : undefined;
  }

  /**
   * This launch's own payment page, while it can still be paid — the server's
   * one reading (`openCheckout`, sent as `payUrl`), never worked out here.
   * Nothing new can be priced for the launch while it stands: the name is
   * reserved for it, and a payment on it still buys what it was made for.
   */
  function openInvoice() {
    const invoice = session.launch?.invoice;
    return invoice?.state === 'created' && typeof invoice.payUrl === 'string' ? invoice.payUrl : undefined;
  }

  /**
   * «بعد …» — how long until a moment, in the counting `sinceSaid` already
   * does. It measures `now - at`, so the wait is handed to it mirrored about
   * now; duplicating Arabic's plural rules for a second direction is how the
   * two drift apart.
   */
  function untilSaid(at, now = Date.now()) {
    return typeof at !== 'number' || at <= now ? 'قريبًا' : sinceSaid(now - (at - now), now, 'بعد');
  }

  /**
   * Drop the open page this launch is waiting on, so the code can be priced
   * now. The server asks the gateway at that moment and obeys it
   * (`dropLaunchCheckout`): paid, nothing is dropped and the merchant is told
   * so; still unpaid, the page is given up and the name and server it held are
   * let go.
   */
  async function dropOpenPage() {
    const invoice = session.launch?.invoice;
    if (!invoice || session.dropping) return;
    const mine = session;
    session.dropping = true;
    session.dropError = undefined;
    redrawReview();
    let answer;
    try {
      answer = await options.api(`/api/projects/${session.project.projectId}/launch`, { method: 'POST', body: { drop: invoice.id } });
    } catch (error) {
      if (session !== mine) return;
      session.dropping = false;
      session.dropError = error?.message ?? 'تعذّر إلغاء صفحة الدفع الآن — أعد المحاولة';
      // Paid after all: the screen is re-read from the server rather than guessed at here.
      if (error?.launch) session.launch = error.launch;
      redrawReview();
      return;
    }
    if (session !== mine) return;
    session.dropping = false;
    if (answer.launch !== undefined) session.launch = answer.launch;
    if (session.launch?.invoice === undefined && session.newDomain?.order) {
      // A successful drop lets the old hold go. Re-read its actual state and
      // require a fresh quote even when the old quote's clock still runs.
      session.domainNeedsQuote = true;
      try {
        const refreshed = await options.api('/api/domains');
        if (session !== mine) return;
        session.domainView = refreshed;
        const current = session.domainView.orders?.find((order) => order.id === session.newDomain.order.id);
        if (current) session.newDomain.order = current;
      } catch {
        if (session !== mine) return;
        session.reviewError = new Error('أُلغي الطلب، وتعذّر تحديث حالة الدومين — أعد فتح شاشة النشر قبل الشراء.');
      }
    }
    /**
     * The field opens on this render, and the code the merchant had already
     * typed is priced at once — the press they came here to make, without a
     * second one.
     */
    redrawReview();
    if ((session.code ?? '').trim() !== '') await priceLaunch();
  }

  let codeTimer;
  /**
   * The bill re-read **from the server** with the code the merchant typed.
   *
   * Nothing about a discount is worked out in this browser: the parts and the
   * total come back from `GET …/launch?code=`, which reserves nothing and
   * counts nothing — a use is spent when money moves, not when a code is typed
   * (`coupons.ts`). The press prices again under its own read, so an answer
   * gone stale between the two costs a retry and never a wrong charge.
   */
  async function priceLaunch() {
    const invoice = session.launch?.invoice;
    if (heldCheckout() || invoice?.state === 'paid' || invoice?.outcome === 'in-review') return;
    const mine = session;
    const typed = (session.code ?? '').trim();
    if (typed === '') {
      session.quote = undefined;
      redrawReview();
      return;
    }
    session.quote = { asking: true };
    redrawReview();
    let answer;
    try {
      answer = await options.api(`/api/projects/${session.project.projectId}/launch?code=${encodeURIComponent(typed)}`);
    } catch (error) {
      answer = { quote: { ok: false, message: error?.message ?? 'تعذّر حساب السعر الآن — أعد المحاولة' } };
    }
    // An answer for a code the merchant has since changed is stale.
    if (session !== mine || (session.code ?? '').trim() !== typed) return;
    if (answer.launch) session.launch = answer.launch;
    session.quote = answer.quote ?? { ok: false, message: 'تعذّر حساب السعر الآن — أعد المحاولة' };
    redrawReview();
  }

  /** The review drawn again without taking the caret out of the code field mid-typing. */
  function redrawReview() {
    if (session.step !== 'review') return;
    const had = view?.querySelector('.publish-code') === document.activeElement;
    renderReview();
    const field = view?.querySelector('.publish-code');
    if (had && field) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    }
  }

  /**
   * The bill as the screen shows it: each line's price, and the total.
   *
   * With no code it is the catalogue the cards read. With one, every number is
   * the server's own answer (`session.quote`), matched to its line by what the
   * line buys — so what is shown is what will be charged.
   */
  function billWithCode(lines) {
    const held = heldCheckout();
    if (held) {
      const kept = lines.map((line) => {
        const share = session.launch.parts?.find((part) => part.kind === line.kind);
        return share?.amount === undefined ? line
          : { ...line, amount: share.amount, money: options.money(share.amount) };
      });
      return { lines: kept, total: held.amount };
    }
    const quote = session.quote;
    if (!quote?.ok) {
      const total = Math.round(lines.reduce((sum, line) => sum + line.amount * 100, 0)) / 100;
      return { lines, total };
    }
    const priced = lines.map((line) => {
      const share = (quote.parts ?? []).find((part) => part.kind === line.kind);
      if (!share) return line;
      return {
        ...line,
        amount: share.payable,
        money: share.payable === 0 ? 'مجّانًا بالكود' : options.money(share.payable),
        was: share.payable < share.listed ? options.money(share.listed) : undefined,
        off: share.label,
      };
    });
    return { lines: priced, total: quote.payable, listed: quote.listed, label: quote.label };
  }

  function renderReview() {
    const content = node('section', 'publish-panel');
    const updating = Boolean(session.project.publishedAt);
    content.append(
      node('h3', '', updating ? 'راجع التحديث' : 'راجع الإطلاق'),
      node('p', 'publish-lead', updating
        ? 'سننشئ نسخة جديدة، ثم نفعّلها بعد اكتمال البناء.'
        : 'هذه هي الوجهة التي ستصبح متاحة للزوار بعد نجاح البناء.'),
    );
    const review = node('div', 'publish-review');
    const plan = selectedPlan();
    // Several things on one invoice: what happens after paying is the lead — said once, never again under the bill.
    const combinedLead = purchases().length > 1 ? afterPaying() : undefined;
    if (combinedLead) {
      content.querySelector('.publish-lead').textContent = combinedLead;
    } else if (plan?.dedicated) {
      content.querySelector('.publish-lead').textContent =
        'بعد الدفع ننشئ خادمك الخاصّ، ونثبّت عليه بيئة التشغيل، ثمّ ننشر موقعك عليه تلقائيًّا.';
    } else if (plan?.seatOn) {
      // A paid shared plan ends when the site moves — said before, as the bill for a new server says it.
      const shared = session.plans.plans?.find((item) => item.id === session.plans.current);
      content.querySelector('.publish-lead').textContent = (session.project.publishedAt
        ? `ننقل موقعك مع بياناته إلى خادمك «${plan.server.name}» تلقائيًّا، ويتوقّف دقائق أثناء النقل فقط. بلا تكلفةٍ إضافيّة.`
        : `ننشر موقعك على خادمك «${plan.server.name}» تلقائيًّا، بلا تكلفةٍ إضافيّة.`)
        + (shared && shared.priceYearUsd > 0 ? ` وتنتهي باقتك المشتركة «${shared.label}» عند الانتقال.` : '');
    }
    const rows = [
      ['العنوان', selectedAddress()],
      ['الاستضافة', plan?.label ?? 'الباقة الحالية'],
      ...(plan?.dedicated || plan?.seatOn ? [['مساحة الموقع', sizeLabel(session.seatSize)]] : []),
      ...(paidTerm(plan) ? [['المدّة', termLabel()]] : []),
      ['قاعدة البيانات', databaseLabel()],
      ['طريقة التحديث', updating ? 'استبدال بعد اكتمال البناء' : 'إطلاق جديد'],
    ];
    for (const [label, value] of rows) {
      const row = node('div', 'publish-review-row');
      row.append(node('span', '', label), node('b', '', value));
      review.append(row);
    }
    content.append(review);

    const decision = planDecision();
    const listed = billLines();
    if (listed.length > 0) {
      const priced = billWithCode(listed);
      const lines = priced.lines;
      const bill = node('div', 'publish-bill');
      // One bill: each thing it buys on its own line, and one total — one payment.
      if (lines.length > 1 || lines[0].kind === 'domain') {
        const list = node('ul', 'publish-bill-lines');
        for (const line of lines) {
          const item = node('li');
          const price = node('b', '', line.money);
          // The code's effect said on the part it touched, and nowhere else.
          if (line.was) price.prepend(node('s', 'publish-bill-was', line.was), node('span', 'publish-bill-off', line.off ?? ''));
          item.append(node('span', '', line.label), price);
          list.append(item);
        }
        bill.append(list);
      }
      const total = priced.total;
      bill.append(
        node('span', '', lines.length > 1 ? 'المستحق اليوم · فاتورةٌ واحدة' : 'المستحق اليوم'),
        node('strong', '', total === 0 ? 'مجّانًا بالكود' : options.money(total)),
      );
      if (Number.isFinite(priced.listed) && priced.listed > total) {
        bill.append(node('small', 'publish-bill-off', `كان ${options.money(priced.listed)} · ${priced.label ?? ''}`));
      }
      /**
       * «كود خصم (اختياريّ)» — the same field, in the same words, as every
       * other checkout on this platform. Typing one re-reads the amount from
       * the server; nothing about the price is decided here.
       */
      const coupon = node('div', 'publish-coupon');
      const code = node('input', 'publish-code');
      code.type = 'text';
      code.placeholder = 'كود خصم (اختياريّ)';
      code.value = session.code ?? '';
      code.autocomplete = 'off';
      code.autocapitalize = 'off';
      code.spellcheck = false;
      code.dir = 'ltr';
      code.style.textTransform = 'uppercase';
      /**
       * A payment page already open for this launch: a code cannot be put on
       * the page the gateway is already printing, and the name cannot be
       * reserved for a second one.
       *
       * ⚠️ What stood here was the field shut and «أكمل دفع صفحتك المفتوحة،
       * أو ألغِها من بوّابة الدفع — أو اتركها تنتهي من نفسها خلال يوم»: a
       * merchant who abandoned a checkout and came back with a code was told
       * to pay it or wait a day — «هذا هراء» (the founder, 2026-10-03). The
       * page is now **said** — what it costs and when it frees itself — with
       * the one press that gives it up beside it, and the code is written here
       * before that press so the drop prices it in the same breath.
       *
       * The field is shut only where a drop is impossible: money has arrived
       * on this launch, so nothing of it is priced again.
       */
      const openPage = openInvoice();
      const invoice = session.launch?.invoice;
      const paidPage = invoice !== undefined && (invoice.state === 'paid' || invoice.outcome === 'in-review');
      if (paidPage) {
        code.disabled = true;
        code.value = '';
      } else {
        code.oninput = () => {
          session.code = code.value;
          session.quote = undefined;
          clearTimeout(codeTimer);
          /**
           * Not priced while a page stands: the server's quote is capped per
           * account (`codeLookupSpent`), and spending a lookup on an amount
           * that cannot be pressed yet buys the merchant nothing. The drop is
           * what prices it.
           */
          if (heldCheckout()) return;
          codeTimer = setTimeout(() => void priceLaunch(), 450);
        };
      }
      coupon.append(code);
      if (paidPage) {
        coupon.append(node('small', 'publish-warning',
          'وصلتنا دفعتُك لهذا الإطلاق — لا تدفع مرّةً أخرى، ولا يُضاف كود إليه. تابع تجهيزه من شاشة التقدّم.'));
      } else if (invoice?.preInvoice) {
        const row = node('div', 'publish-open-page');
        row.append(node('small', 'publish-warning',
          `طلبك محفوظ بمبلغ ${options.money(invoice.amount)} ولم نطلب فاتورة بعد. استكمله بالسعر والكود المحفوظين، أو ألغِه لحساب الكود الجديد.`));
        const drop = button(session.dropping ? 'نُلغي الطلب…' : 'ألغِ الطلب السابق واحسب الكود', 'bordered publish-drop');
        drop.disabled = session.dropping === true || session.checkoutUnverified === true;
        drop.onclick = () => void dropOpenPage();
        row.append(drop);
        const resume = button('استكمل الطلب المحفوظ', 'bordered publish-resume');
        resume.disabled = session.dropping === true || session.checkoutUnverified === true;
        resume.onclick = () => void launchCheckout();
        row.append(resume);
        if (session.dropError) row.append(node('small', 'publish-warning', session.dropError));
        coupon.append(row);
      } else if (openPage) {
        const row = node('div', 'publish-open-page');
        // What is open, in money and in time: the merchant decides between paying it and giving it up.
        row.append(node('small', 'publish-warning',
          `لديك صفحة دفعٍ مفتوحة لهذا الإطلاق بمبلغ ${options.money(invoice?.amount ?? 0)}، `
          + `وتنتهي من نفسها ${untilSaid(invoice?.freesAt)}. ألغِها الآن ليُحسب الكود، أو أكمل دفعها كما هي.`));
        const drop = button(session.dropping ? 'نُلغي صفحة الدفع…' : 'ألغِ صفحة الدفع السابقة واحسب الكود', 'bordered publish-drop');
        drop.disabled = Boolean(session.dropping);
        drop.onclick = () => void dropOpenPage();
        row.append(drop);
        const resume = node('a', 'publish-link', 'أكمل الدفع المفتوح');
        resume.href = openPage;
        row.append(resume);
        // Refused, or the gateway unreachable: its own words, and the page is untouched.
        if (session.dropError) row.append(node('small', 'publish-warning', session.dropError));
        coupon.append(row);
      } else if (session.quote?.asking) coupon.append(node('small', 'publish-bill-off', 'يُحسب السعر…'));
      // Refused: why, in its own words — and nothing is bought.
      else if (session.quote && session.quote.ok === false) {
        coupon.append(node('small', 'publish-warning', session.quote.message ?? 'تعذّر حساب السعر الآن'));
      }
      bill.append(coupon);
      if (decision.checkout || plan?.dedicated) {
        bill.append(node('small', '', session.term === 'month'
          ? 'يُجدَّد كلّ شهر، ونذكّرك قبل موعده'
          : session.term === 'half-year' ? 'تجديدٌ كلّ ستّة أشهر' : 'تجديدٌ سنويّ'));
      }
      const after = combinedLead === undefined ? afterPaying() : undefined;
      if (after) bill.append(node('small', 'publish-bill-promise', after));
      if (plan?.dedicated) {
        // The founder's rule: the term runs on the machine's own clock — said before the money, as it is.
        bill.append(node('small', '', `بلا رسوم إعداد · يجهز ${setupSaid()}. تبدأ مدّتك لحظة إنشاء خادمك (قبل جاهزيّته بدقائق عادةً، ولا نحتسب انتظارًا أطول من ثلاث ساعات)، وتنتهي قبل تمام مدّتها بثماني عشرة ساعة نحفظ فيها نسخةً كاملةً من بيانات موقعك — ونراسلك بموعد نهايتها بالضبط`));
        // What will reach them when it is done — promised before the money, and only when true.
        if (mailState() === 'confirmed') bill.append(node('small', 'publish-bill-promise', 'نرسل لك بريدًا حين يعمل موقعك — وعلى واتساب أيضًا إن ربطته.'));
        else if (mailState() === 'unconfirmed') bill.append(confirmMailRow('أكّده قبل الدفع لتصلك رسالة اكتمال التجهيز'));
        // A site already live moves with its data — said before the money, not after.
        if (session.project.publishedAt) {
          const shared = session.plans.plans?.find((item) => item.id === session.plans.current);
          bill.append(node('small', 'publish-move-note', 'موقعك منشورٌ الآن: ننقله مع بياناته إلى خادمه حين يجهز، ويتوقّف دقائق أثناء النقل فقط.'
            + (shared && shared.priceYearUsd > 0 ? ` وتنتهي باقتك المشتركة «${shared.label}» عند الانتقال.` : '')));
        }
      }
      content.append(bill);
    }

    if (session.plans.subscription?.standing?.state === 'purged') {
      content.append(node('p', 'publish-warning', 'انتهت فترة الاحتفاظ وحُذفت بيانات الاستضافة السابقة. الدفع ينشئ مدة جديدة، ولا يستعيد تلك البيانات.'));
    }
    // The launch could not be kept as chosen — its own words, and an open page offered where one is.
    if (session.reviewError) {
      content.append(node('p', 'publish-warning', session.reviewError.message ?? 'تعذّر حفظ اختيارك الآن.'));
      if (typeof session.reviewError.payUrl === 'string') {
        const resume = node('a', 'publish-link', 'أكمل الدفع المفتوح');
        resume.href = session.reviewError.payUrl;
        content.append(resume);
      }
    }
    if (session.priceMoved) content.append(node('p', 'publish-warning', 'تغيّر سعر الدومين منذ اخترته — راجع السعر الجديد في الفاتورة ثمّ اضغط الدفع.'));

    const back = () => { session.step = 'hosting'; session.priceMoved = false; render(); };
    const paying = listed.length > 0;
    // A code worth the whole bill: nothing goes to a payment page, so the press is not «الدفع».
    const free = paying && session.quote?.ok === true && session.quote.payable === 0;
    const renewing = lapsedPlan() !== undefined && plan?.id === session.plans.current;
    const label = session.launch?.invoice?.preInvoice ? 'استكمل الطلب المحفوظ'
      : free ? (updating ? 'انشر التحديث بالكود' : 'انشر بالكود')
      : paying ? (renewing ? 'جدّد باقتك ثمّ انشر' : 'الدفع ثم النشر')
        : decision.seat ? 'النشر على خادمك' : updating ? 'نشر التحديث' : 'نشر المشروع';
    const working = paying ? PAYING_SAID : decision.seat ? 'نضيف موقعك إلى خادمك…' : 'نبدأ النشر…';
    /**
     * A code the server refused, or one still being priced, buys nothing: the
     * press waits for an amount this side did not invent. The server refuses
     * the same code again at the press — this only spares the merchant a
     * failed checkout.
     */
    const codeUnsettled = Boolean(session.quote) && session.quote.ok !== true;
    const disabled = decision.blocked || (paying && session.plans.payments !== true)
      || Boolean(session.reviewError) || session.checkoutUnverified === true || codeUnsettled;
    if (paying && session.plans.payments !== true) content.append(node('p', 'publish-warning', 'الدفع غير متاحٍ الآن، فلا يمكن شراء باقةٍ مدفوعة في هذا الوقت.'));
    content.append(footer(back, {
      label,
      working,
      slow: paying ? 'ما زلنا نجهّزها — لا تضغط مرّةً أخرى' : undefined,
      run: () => commit(),
    }, disabled));
    shell(content);
  }

  /** The choice kept on the server before the review is shown — its refusal said there, before any money. */
  async function toReview() {
    session.reviewError = undefined;
    session.priceMoved = false;
    try {
      session.priceMoved = !(await freshDomainOrder());
      await writeLaunch();
    } catch (error) {
      /**
       * A refusal of the choice stops the review, before any money. A launch
       * that could not be kept for a moment — the connection, the server busy —
       * stops only a purchase: its return must find the launch; a free
       * publish needs none, and is not held back for it.
       */
      const refused = Number.isFinite(error?.status) && error.status >= 400 && error.status < 500;
      if (refused || purchases().length > 0) session.reviewError = error;
    }
    session.step = 'review';
    render();
    /**
     * A code held from an earlier visit to this screen is priced against the
     * choice as it stands now, never against the one it was quoted for: the
     * plan or the term may have changed on the way back through الاستضافة.
     */
    if (typedCode() !== undefined) await priceLaunch();
  }

  async function commit() {
    if (session.launch?.invoice?.preInvoice) return launchCheckout();
    const decision = planDecision();
    if (decision.blocked) return;
    const buying = purchases();
    if (buying.length > 1) return launchCheckout();
    if (buying[0] === 'domain') return domainCheckout();
    if (decision.checkout) return checkout();
    if (decision.seat) {
      await seatOnServer();
      return;
    }
    await publish();
  }

  /** A checkout's return is remembered in this browser only as a pointer — which purchase to ask about; the choice is the server's. */
  function rememberPayment(purchaseId) {
    try {
      localStorage.setItem('nobel.pending-payment', JSON.stringify({ purchaseId, projectId: session.project.projectId, createdAt: Date.now(), account: localStorage.getItem('nobel.email') }));
    } catch {
      // The return URL names the purchase too.
    }
  }

  /**
   * A launch that buys more than one thing: one invoice for all of it
   * (`POST /launch`). The page sends its checkout key and nothing else — every
   * price is the server's. A second press, a second tab, Back from the payment
   * page: the same invoice.
   */
  async function launchCheckout(requoted = false) {
    if (session.launchCheckoutBusy || session.checkoutUnverified) return;
    const mine = session;
    mine.launchCheckoutBusy = true;
    try {
      const resume = session.launch?.invoice?.preInvoice ? session.launch.invoice.id : undefined;
      if (resume === undefined && !(await freshDomainOrder())) {
        session.priceMoved = true;
        renderReview();
        return undefined;
      }
      if (resume === undefined) await writeLaunch();
      const keyed = { projectId: session.project.projectId, ...choiceOf() };
      const answer = await options.api(`/api/projects/${session.project.projectId}/launch`, {
        method: 'POST',
        // The code as typed, and nothing else about the money: the server prices every part.
        body: resume === undefined ? { checkoutKey: checkoutKeyFor(keyed), code: typedCode() } : { resume },
      });
      if (session !== mine) return undefined;
      if (answer.state !== 'created') forgetCheckoutKey(keyed);
      session.launch = answer.launch ?? session.launch;
      if (answer.payUrl) {
        rememberPayment(answer.purchaseId);
        window.location.href = answer.payUrl;
        return LEAVING;
      }
      await watchLaunch();
    } catch (error) {
      if (session !== mine) return undefined;
      // The gateway closed the page that held the name, nothing charged: price it again and press once more per press, as `dropOpenPage` does.
      if (error?.status === 409 && String(error.message ?? '').includes(NAME_PAGE_OVER_SAID) && !requoted) {
        mine.domainNeedsQuote = true;
        mine.launchCheckoutBusy = false;
        return await launchCheckout(true);
      }
      try {
        const observed = await options.api(`/api/projects/${session.project.projectId}/launch`);
        if (session !== mine) return undefined;
        session.launch = observed.launch ?? undefined;
        const invoice = session.launch?.invoice;
        if (invoice?.preInvoice) {
          session.dropError = error?.message ?? 'تعذّر استكمال الطلب الآن — يمكنك المحاولة أو إلغاء الطلب.';
          renderReview();
          return undefined;
        }
        if (invoice?.state === 'paid' || heldCheckout()) {
          await watchLaunch();
          return undefined;
        }
        if (Number.isFinite(error?.status) && error.status >= 400 && error.status < 500) {
          renderNotCharged(error);
          return undefined;
        }
      } catch {
        // A failed reread supplies no evidence that the request had no effect.
      }
      if (session !== mine) return undefined;
      session.checkoutUnverified = true;
      session.reviewError = new Error('تعذّر التحقق من طلب الدفع — أعد فتح شاشة النشر لمتابعة حالته، ولا تبدأ دفعة أخرى.');
      renderReview();
    } finally {
      mine.launchCheckoutBusy = false;
    }
    return undefined;
  }

  /** A new name alone — the site keeps hosting that carries it: the name's own checkout, noted on the launch. */
  async function domainCheckout() {
    try {
      if (!(await freshDomainOrder())) {
        session.priceMoved = true;
        renderReview();
        return undefined;
      }
      await writeLaunch();
      const order = session.newDomain.order;
      const answer = await options.api(`/api/domains/orders/${encodeURIComponent(order.id)}/checkout`, {
        method: 'POST',
        body: { code: typedCode() },
      });
      await writeLaunch(answer.purchaseId);
      if (answer.payUrl) {
        rememberPayment(answer.purchaseId);
        window.location.href = answer.payUrl;
        return LEAVING;
      }
      await continueLaunch();
    } catch (error) {
      renderNotCharged(error);
    }
    return undefined;
  }

  /**
   * Where the site is published, as the publish routes take it: the platform
   * address, a name of the account's — or the one bought with this launch,
   * linked the moment it is registered (`domainLinks.ts`) — or an outside one.
   */
  function publishTarget() {
    const bought = session.addressMode === 'buy' ? session.launch?.address?.domainId : undefined;
    return {
      // A name bought with this launch publishes on the site's own platform address first — the one it already has.
      slug: session.addressMode === 'platform' ? optionalText(session.slug) ?? undefined : undefined,
      customDomain: session.addressMode === 'external' ? session.customDomain : undefined,
      ownedDomainId: session.addressMode === 'owned' ? session.ownedDomainId : bought,
    };
  }

  /**
   * Onto a server the merchant already has. Nothing is bought: the platform
   * seats the site, carries it there — its data too, if it is live — and this
   * screen follows it as it follows a new server.
   */
  async function seatOnServer() {
    const plan = selectedPlan();
    if (!plan?.seatOn) return;
    try {
      await writeLaunch();
      await options.api(`/api/projects/${session.project.projectId}/seat`, {
        method: 'POST',
        body: { serverId: plan.seatOn, seat: session.seatSize, ...publishTarget() },
      });
      await watchDedicated();
    } catch (error) {
      session.error = error;
      renderFailure();
    }
  }

  async function checkout() {
    if (planDecision().dedicated) {
      try {
        await writeLaunch();
        const choice = { planId: session.planId, term: session.term, seat: session.seatSize, ...publishTarget() };
        const keyed = { projectId: session.project.projectId, ...choice };
        const answer = await options.api(`/api/projects/${session.project.projectId}/dedicated`, {
          method: 'POST',
          body: { ...choice, checkoutKey: checkoutKeyFor(keyed), code: typedCode() },
        });
        // Kept across the hand-off: Back from the payment page and a second press,
        // or a second tab, must reach the SAME open checkout, not mint another
        // invoice. The server reuses a key only while its checkout is open, so the
        // key is spent only when an answer comes back finished.
        if (answer.state !== 'created') forgetCheckoutKey(keyed);
        // Noted on the launch, so the return — on this device or another — knows what it paid for.
        await writeLaunch(answer.purchaseId);
        if (answer.payUrl) {
          rememberPayment(answer.purchaseId);
          window.location.href = answer.payUrl;
          return LEAVING;
        }
        await watchDedicated();
      } catch (error) {
        renderNotCharged(error);
      }
      return undefined;
    }
    try {
      await writeLaunch();
      const answer = await options.api(`/api/projects/${session.project.projectId}/checkout`, {
        method: 'POST',
        body: { planId: session.planId, term: session.term, code: typedCode() },
      });
      await writeLaunch(answer.purchaseId);
      if (answer.payUrl) {
        rememberPayment(answer.purchaseId);
        window.location.href = answer.payUrl;
        return LEAVING;
      }
      if (answer.state !== 'paid' || answer.granted !== true) {
        // Covered by a code and not started yet: ours to finish, never the merchant's to audit.
        renderNotStarted();
        return;
      }
      await options.refreshProjects();
      session.project = options.getProject() ?? session.project;
      session.plans = await options.api(`/api/plans?projectId=${encodeURIComponent(session.project.projectId)}`);
      await publish();
    } catch (error) {
      renderNotCharged(error);
    }
  }

  /**
   * Refused before any payment began — a price that moved, a sale closed, a
   * connection lost. Said as that, with its own words and «nothing was asked
   * of you», and the way back to the same order with every choice kept —
   * never drawn as a failed publish, whose retry would not have been the payment.
   */
  function renderNotCharged(error) {
    session.step = 'review';
    const content = node('section', 'publish-panel publish-progress-panel');
    content.setAttribute('role', 'alert');
    const offline = error?.offline === true;
    content.append(
      node('div', 'publish-progress-mark warn', '!'),
      node('h3', '', 'لم يبدأ الدفع'),
      node('p', 'publish-lead', offline
        ? 'انقطع الاتصال قبل فتح صفحة الدفع. اضغط مرّةً أخرى — لن تدفع مرّتين.'
        : `${error?.message ?? 'تعذّر فتح صفحة الدفع الآن.'} لم يُطلب منك أيّ دفع.`),
      footer(() => {
        renderReview();
      }, { label: 'أعد المحاولة', working: PAYING_SAID, run: () => commit() }),
    );
    shell(content);
  }

  /** Nothing to pay — a code covered it — and not started yet: ours, and said so. */
  function renderNotStarted() {
    const content = node('section', 'publish-panel publish-progress-panel');
    content.setAttribute('role', 'status');
    content.append(
      node('div', 'publish-progress-mark warn', '!'),
      node('h3', '', 'وصلنا طلبك'),
      node('p', 'publish-lead', 'تأخّر بدء التجهيز قليلًا، وفريقنا عليه الآن. لا يلزمك دفعٌ ولا شيءٌ آخر.'),
    );
    shell(content);
  }

  /**
   * What a merchant may do while a publish runs, and what will tell them how
   * it ended — only what is true. Mail goes for a site's first time live and
   * for a failure (`publishNotices`), never for a routine update that worked;
   * and an update keeps the older build answering until the new one is proved,
   * but for the seconds the switch takes on a site's own server.
   */
  function waitingSaid(release) {
    // Until the server has said how this release goes, nothing it has not said.
    if (release?.lettered === undefined) return 'يمكنك إغلاق الصفحة، وتجد النتيجة هنا.';
    if (release.mode === 'redeploy') {
      if (release.pausesAtSwitch !== true) return 'يبقى موقعك الحاليّ يعمل حتّى تجهز النسخة الجديدة. يمكنك إغلاق الصفحة، وتجد النتيجة هنا.';
      return `ننشر التعديلات الآن، ويبقى موقعك يستقبل زوّاره أثناء البناء${release.target?.database?.onServer === true ? ' وتحديث بياناته' : ''}، ولا يتوقّف إلّا ثوانيَ عند التحويل. يمكنك إغلاق الصفحة، وتجد النتيجة هنا.`;
    }
    return release.lettered === true && mailState() === 'confirmed'
      ? 'يمكنك إغلاق الصفحة: نكمل النشر ونراسلك حين يعمل موقعك.'
      : 'يمكنك إغلاق الصفحة: نكمل النشر، وتجد النتيجة هنا.';
  }

  function progressContent() {
    const content = node('section', 'publish-panel publish-progress-panel');
    if (session.project.publication === 'review') {
      content.setAttribute('role','status');
      content.append(node('h3','','نراجع نتيجة النشر'),node('p','publish-lead',
        'نتيجة التنفيذ لم تتأكد بعد. لا تبدأ محاولة أخرى ولا يلزمك دفع جديد. يمكنك إغلاق الصفحة والعودة لمتابعة الحالة.'));
      const dismiss=button('إغلاق');dismiss.onclick=close;content.append(dismiss);
      return content;
    }
    const operation = session.project.publicationOperation;
    if (operation && ['queued', 'working'].includes(operation.state) && operation.kind !== 'publish') {
      content.setAttribute('role', 'status');
      content.append(node('h3', '', 'طلبك قيد التنفيذ'), node('p', 'publish-lead', 'قُبل طلبك وننتظر تأكيد نتيجته. لا تبدأ محاولة أخرى.'));
      const dismiss = button('إغلاق'); dismiss.onclick = close; content.append(dismiss);
      return content;
    }
    // The server's one judgement (`releaseLeftPreviousServing`), never re-derived here.
    const previousProvenSafe = session.release?.previousServing === true;
    content.append(
      node('div', 'publish-progress-mark', session.release?.phase === 'failed' ? '!' : session.result ? '✓' : ''),
      node('h3', '', session.result ? 'الموقع يعمل الآن' : session.release?.phase === 'failed' ? 'تعذّر نشر النسخة الجديدة' : 'ننشر مشروعك'),
      node('p', 'publish-lead', session.result
        ? 'اكتمل البناء وتحولت الزيارات إلى النسخة الجديدة.'
        : session.release?.phase === 'failed' && previousProvenSafe
          ? 'لم تتأثر النسخة المنشورة السابقة. أصلح الخطأ ثم أعد المحاولة.'
          : session.release?.phase === 'failed' && session.release?.servingPublishedAt
            ? 'تعذّر التفعيل على الاستضافة. تحقّق من رابط الموقع ثم أعد المحاولة.'
          : session.release?.phase === 'failed' || session.error ? '' : waitingSaid(session.release)),
    );
    const timeline = node('ol', 'publish-timeline');
    const phase = session.release?.phase ?? 'queued';
    const phases = phasesOf(session.release);
    const at = phases.indexOf(phase);
    phases.forEach((id, index) => {
      // An error on this page is not a step under way: nothing pulses beside it.
      const item = node(
        'li',
        index < at || phase === 'live' ? 'done' : index === at && !session.error ? 'active' : '',
      );
      const label = id === 'migrating' && session.release?.mode === 'redeploy' ? 'حفظ نسخةٍ من بيانات موقعك ثمّ تحديثها' : PHASE_LABELS[id];
      item.append(node('span', '', index < at || phase === 'live' ? '✓' : ''), node('b', '', label));
      timeline.append(item);
    });
    content.append(timeline);
    if (!session.result && session.release?.phase !== 'failed' && !session.error) {
      const heard = heardRow();
      if (heard) content.append(heard);
      if (session.release?.lettered === true && mailState() === 'unconfirmed') {
        content.append(confirmMailRow('أكّده ليصلك خبر عمل موقعك'));
      }
    }
    if (session.release?.failure) content.append(node('p', 'publish-error', session.release.failure));
    else if (session.error?.message) content.append(node('p', 'publish-error', session.error.message));
    if (session.error?.detail) {
      const detail = node('pre', 'publish-error-detail', session.error.detail);
      content.append(detail);
    }
    if (session.result) {
      const link = node('a', 'publish-live-link', session.result.liveUrl);
      link.href = session.result.liveUrl;
      link.target = '_blank';
      link.rel = 'noopener';
      content.append(link);
      const linking = domainLinkRow(session.result.domainLink);
      if (linking) content.append(linking);
      else if (session.result.domainWarning) {
        content.append(node('p', 'publish-warning', `الموقع منشور، والنطاق يحتاج متابعة: ${session.result.domainWarning}`));
      }
      const setup = domainSetupBlock();
      if (setup) content.append(setup);
      const actions = node('footer', 'publish-actions publish-success-actions');
      const copy = button('نسخ الرابط');
      copy.onclick = async () => {
        const copied = await (navigator.clipboard?.writeText(session.result.liveUrl).then(() => true, () => false) ?? Promise.resolve(false));
        options.toast(copied ? 'نُسخ الرابط.' : 'تعذّر النسخ — انسخ عنوان الموقع يدويًّا.');
      };
      const visit = button('فتح الموقع', 'primary');
      visit.onclick = () => window.open(session.result.liveUrl, '_blank', 'noopener');
      actions.append(copy, visit);
      content.append(actions);
    } else if (session.release?.phase === 'failed' || session.error) {
      const actions = node('footer', 'publish-actions');
      const dismiss = button('إغلاق');
      dismiss.onclick = close;
      const retry = button('إعادة المحاولة', 'primary');
      retry.onclick = () => void publish();
      actions.append(dismiss, retry);
      content.append(actions);
    }
    return content;
  }

  let drawnProgress = '';
  const progressKey = () => {
    const release = session.release;
    return JSON.stringify([
      session.project.publication, release?.phase, release?.mode, release?.failure, release?.previousServing, release?.servingPublishedAt,
      release?.lettered, release?.pausesAtSwitch, release?.target?.database?.onServer ?? null,
      session.result?.liveUrl ?? null, session.error?.message ?? null, mailState(),
    ]);
  };
  function renderProgress() {
    drawnProgress = progressKey();
    shell(progressContent());
  }
  /** A poll redraws only what changed — see `refreshDedicated`. */
  function refreshProgress() {
    const heard = view?.querySelector('.publish-heard');
    if (heard && progressKey() === drawnProgress) {
      heard.textContent = heardRow()?.textContent ?? '';
      return;
    }
    renderProgress();
  }

  function renderFailure() {
    session.step = 'progress';
    session.release ??= {
        phase: 'failed',
        failure: session.error?.message ?? 'تعذّر إكمال النشر.',
      };
    renderProgress();
  }

  async function pollRelease() {
    const asking = session;
    try {
      const answer = await options.api(`/api/projects/${session.project.projectId}/state`);
      // An answer that lands after the publish ended — or after its own answer arrived — or on another session, writes over nothing.
      if (session !== asking || session.result !== undefined || (!publishing && !following)) return;
      // Followed by its name: another release begun for the site since is not this one's outcome.
      if (following && followedId !== undefined && answer.release?.id !== undefined && answer.release.id !== followedId) {
        clearInterval(statusTimer);
        following = false;
        options.toast('بدأ نشرٌ آخر لهذا الموقع بعد هذا — نتابعه الآن.');
        void open();
        return;
      }
      if (['idle','busy','review'].includes(answer.publication)) session.project = {...session.project,publication:answer.publication};
      if (answer.publicationOperation?.state === 'deferred' && answer.publicationOperation.id === followedId) {
        clearInterval(statusTimer);
        following = false;
        session.release = undefined;
        session.dedicated = { stage: 'preparing', shared: true };
        await watchDedicated();
        return;
      }
      if (answer.publicationOperation) session.project = { ...session.project, publicationOperation: answer.publicationOperation };
      if (answer.release) session.release = answer.release;
      session.heardAt = Date.now();
    } catch {
      // The POST remains authoritative. A missed progress tick is not a failed release —
      // but it is drawn: «last heard» grows, instead of a screen that looks fine and froze.
    }
    if (session.step === 'progress' && !session.result) refreshProgress();
  }

  /** A release's own name, from a page that may lack `randomUUID` (an older browser, an origin that is not secure). */
  function releaseName() {
    if (typeof crypto.randomUUID === 'function') return `rel_${crypto.randomUUID()}`;
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return `rel_${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  }

  async function publish() {
    if (session?.project.publication === 'review') {renderFailure();return;}
    if (publishing) return;
    // Named before the flag is raised: nothing between them can leave the flag up for good.
    const named = releaseName();
    publishing = true;
    session.step = 'progress';
    session.result = undefined;
    session.error = undefined;
    session.heardAt = undefined;
    session.release = { phase: 'queued' };
    renderProgress();
    clearInterval(statusTimer);
    statusTimer = setInterval(() => void pollRelease(), 1_500);
    try {
      const answer = await options.api(`/api/projects/${session.project.projectId}/publish`, {
        method: 'POST',
        body: {
          releaseId: named,
          ...publishTarget(),
        },
      });
      /**
       * Taken on for a site whose space on the shared hosting is still being
       * made (202): no release began here — the platform publishes it there
       * itself. Followed by its space's stage: «يُجهَّز موقعك», then «يعمل».
       */
      if (answer?.preparing === true) {
        session.release = undefined;
        session.dedicated = { stage: 'preparing', shared: true };
        clearInterval(statusTimer);
        await options.refreshProjects();
        await watchDedicated();
        return;
      }
      if (answer?.accepted === true) {
        if (answer.operation?.id !== named || answer.project?.release?.id !== named) throw new Error('تعذّر تأكيد هوية طلب النشر.');
        session.project = answer.project;
        followRelease(answer.project.release);
        await options.refreshProjects();
        return;
      }
      session.result = {
        ...answer,
        liveUrl: answer.liveUrl ?? options.liveUrlFor(session.project.projectId),
      };
      session.domainSetup = answer.domain && Array.isArray(answer.domainRecords) && answer.domainRecords.length > 0
        ? { domain: answer.domain.domain, display: answer.domain.display, state: answer.domain.state, records: answer.domainRecords, notes: answer.domainNotes }
        : undefined;
      session.release = answer.project?.release ?? { phase: 'live' };
      await options.refreshProjects();
      renderProgress();
      followDomain();
    } catch (error) {
      session.error = error;
      await pollRelease();
      /**
       * The answer lost, not the release: a dropped connection or a proxy's
       * timeout on this long request says nothing of the publish, which the
       * server is still running — followed to its end, not shown as failed.
       * Only then, and only a release this press began: a refusal (a name
       * taken, another publish under way) is the merchant's to read, never an
       * older release's success.
       */
      const phase = session.release?.phase;
      const ours = session.release?.id === named;
      if (ours && (IN_FLIGHT.has(phase) || phase === 'live')) {
        // Hidden meanwhile: nothing drawn behind the merchant's back — shown again, the release is found and followed.
        if (!concealed) followRelease(session.release);
      } else {
        // Refused before this press's release began: its own words, not the last release's.
        if (!ours) session.release = { phase: 'failed', failure: error?.message ?? 'تعذّر إكمال النشر.' };
        renderFailure();
      }
    } finally {
      publishing = false;
      if (!following) clearInterval(statusTimer);
    }
  }

  function render() {
    // Nothing to draw over: the site it was for is gone from the page — closed, never a screen with no project behind it.
    if (!session?.project) {  close();; return; }
    if (session.step === 'launch') {  shell(launchContent());; return; }
    if (session.step === 'address') {  renderAddress();; return; }
    if (session.step === 'hosting') {  renderHosting();; return; }
    if (session.step === 'review') {  renderReview();; return; }
    if (session.step === 'dedicated') {
      drawnDedicated = dedicatedKey();
       shell(dedicatedContent());; return;
    }
     renderProgress();
  }

  /**
   * A launch the server keeps, as this page's fields — the same choice on
   * every device, after a reload, after the payment page.
   */
  function fieldsOfLaunch(launch, plans) {
    const address = launch.address ?? {};
    const hosting = launch.hosting ?? {};
    return {
      addressMode: address.kind === 'sawiha' ? 'platform' : address.kind === 'new' ? 'buy' : address.kind,
      slug: address.kind === 'sawiha' ? address.slug : undefined,
      ownedDomainId: address.kind === 'owned' ? address.domainId : undefined,
      customDomain: address.kind === 'external' ? address.domain : undefined,
      newOrderId: address.kind === 'new' ? address.orderId : undefined,
      planId: hosting.kind === 'shared' || hosting.kind === 'server-new' ? hosting.planId
        : hosting.kind === 'server-seat' ? `seat:${hosting.serverId}`
          : hosting.kind === 'own-server' ? ON_OWN_SERVER.id
            : hosting.kind === 'free' ? plans.plans?.find((plan) => plan.priceYearUsd === 0)?.id
              : undefined,
      term: hosting.term,
      seat: hosting.seat,
    };
  }

  async function load(project, over) {
    const [plans, slugInfo, domainView, dedicated, servers, launchAnswer, contact, siteDomains] = await Promise.all([
      options.api(`/api/plans?projectId=${encodeURIComponent(project.projectId)}`),
      options.api(`/api/projects/${project.projectId}/slug`).catch(() => undefined),
      options.api('/api/domains').catch(() => undefined),
      options.api(`/api/projects/${project.projectId}/dedicated`).catch(() => undefined),
      options.api('/api/servers').catch(() => undefined),
      options.api(`/api/projects/${project.projectId}/launch`).catch(() => undefined),
      options.api('/api/domains/contact').catch(() => undefined),
      options.api(`/api/projects/${project.projectId}/domains`).catch(() => undefined),
    ]);
    const launch = launchAnswer?.launch ?? undefined;
    // An older page's draft, read once — only where the server keeps no launch for this site yet.
    const legacy = takeLegacyDraft(project.projectId);
    const draft = over ?? (launch ? fieldsOfLaunch(launch, plans) : legacy);
    const slug = draft?.slug ?? slugInfo?.slug ?? project.slug ?? '';
    const purchased = draft?.intent === 'domain' && draft.addressMode !== 'platform'
      && typeof draft.domainOrderId === 'string'
      ? domainView?.domains?.find((domain) => domain.orderId === draft.domainOrderId
        && domain.state === 'active' && domain.dnsState === 'active')
      : undefined;
    // A name bought with this launch: its order as the account lists it — still held for this launch, or chosen again.
    const newOrder = typeof draft?.newOrderId === 'string'
      ? domainView?.orders?.find((order) => order.id === draft.newOrderId && ['quoted', 'payment-pending'].includes(order.state))
      : undefined;
    /**
     * ⚠️ A site republished with an outside domain showed its platform address
     * as «العنوان» (audit, 2026-09-30): the domain it answers on is what it is
     * reached at, and what an update keeps.
     */
    const outside = project.publishedAt ? siteDomains?.domains?.find((row) => row.control !== 'managed') : undefined;
    const assigned = domainView?.domains?.find((domain) => domain.assignment?.projectId === project.projectId);
    // A name kept as this launch's: while its order is still held, or once its invoice exists. An older page's «buy» was the console's road — the platform address until then.
    const addressMode = purchased ? 'owned'
      : draft?.addressMode === 'buy' ? (typeof draft.newOrderId === 'string' && (newOrder || launch?.invoice) ? 'buy' : 'platform')
        : draft?.addressMode ?? (draft?.customDomain ? 'external' : assigned ? 'owned' : outside ? 'external' : 'platform');
    session = {
      project,
      plans,
      slugInfo,
      slug,
      slugReady: slugInfo === undefined || slugInfo.available === true,
      domainView,
      contactProfile: contact?.profile,
      launch,
      legacy,
      customDomain: draft?.customDomain ?? (addressMode === 'external' ? outside?.domain ?? '' : ''),
      ownedDomainId: purchased?.id ?? draft?.ownedDomainId ?? assigned?.id,
      addressMode,
      newDomain: addressMode === 'buy'
        ? { order: newOrder ?? (launch?.address?.kind === 'new' ? { id: launch.address.orderId, domain: launch.address.domain } : undefined), query: launch?.address?.domain?.split('.')[0] }
        : undefined,
      dedicated,
      serverCatalog: servers?.catalog,
      planId: plans.plans?.some((plan) => plan.id === draft?.planId)
        || servers?.catalog?.plans?.some((plan) => plan.id === draft?.planId)
        || dedicated?.owned?.some((server) => `seat:${server.id}` === draft?.planId)
        || draft?.planId === ON_OWN_SERVER.id && plans.current === ON_OWN_SERVER.id
        ? draft.planId
        // No free tier offered (the shared pool live): a site on none starts on the first plan sold, never on a card not shown.
        : plans.freeOffered === false && plans.current !== ON_OWN_SERVER.id && !plans.plans?.some((plan) => plan.id === plans.current)
          ? plans.plans?.find((plan) => plan.action !== 'unavailable')?.id ?? plans.current
          : plans.current,
      seatSize: ['standard', 'larger', 'largest'].includes(draft?.seat) ? draft.seat : 'standard',
      term: ['month', 'half-year', 'year'].includes(draft?.term) ? draft.term : 'year',
      /**
       * The code the merchant types at review. It lives here and nowhere else
       * — never in storage, never in a draft the next visitor could read —
       * and what it is worth is only ever the server's answer (`quote`).
       */
      code: '',
      quote: undefined,
      step: 'address',
    };
    // Carried to the server once, so a payment it started resumes from there on any device.
    if (launch === undefined && legacy !== undefined && over === undefined) await writeLaunch().catch(() => undefined);
  }

  /** Whether a launch has nothing left under way — its progress is the answer, not the steps. */
  /** The server's one reading (`launchSettled` in `launches.ts`, sent as `settled`) — never worked out again here. */
  function launchSettled(launch) {
    return !launch || launch.settled === true;
  }

  async function open() {
    concealed = false;
    if (publishing && session) {
      // Hidden and shown again mid-publish: the asking starts again with it, so «آخر تحقّق» stays true.
      clearInterval(statusTimer);
      statusTimer = setInterval(() => void pollRelease(), 1_500);
      renderProgress();
      return;
    }
    // Whatever was followed before belongs to the session about to be replaced.
    clearInterval(statusTimer);
    following = false;
    const project = options.getProject();
    if (!project) return;
    showView();
    ensureView().replaceChildren(node('div', 'publish-loading', 'نجهّز خيارات النشر…'));
    enterHistory();
    try {
      await load(project);
      if (session.launch?.invoice?.preInvoice) {
        session.step = 'review';
        renderReview();
        return;
      }
      // A launch paid and still under way opens on its progress — the same on every device.
      if (session.launch?.invoice?.verificationPending === true
        || session.launch?.invoice?.state === 'paid' && !launchSettled(session.launch)
          && (session.launch.combined === true || session.launch.hosting?.kind === 'shared' || session.launch.publishUnfinished === true)) {
        await watchLaunch();
        return;
      }
      // A server still being made for this site opens on its progress, not on a
      // form that would offer to buy it again.
      const stage = session.dedicated?.stage;
      if (['preparing', 'installing', 'publishing'].includes(stage)
        || stage === 'attention' && session.dedicated?.hostReady !== true) {
        await watchDedicated();
        return;
      }
      const observed = await options.api(`/api/projects/${project.projectId}/state`).catch(() => undefined);
      if (['idle','busy','review'].includes(observed?.publication)) session.project = {...session.project,publication:observed.publication};
      if (session.project.publication === 'review') {renderFailure();return;}
      if (observed?.publicationOperation) session.project = { ...session.project, publicationOperation: observed.publicationOperation };
      const operation = session.project.publicationOperation;
      const running = observed?.release;
      if (operation && ['queued', 'working'].includes(operation.state)) {
        if (operation.kind === 'publish' && running?.id === operation.id) followRelease(running);
        else renderFailure();
        return;
      }
      if (IN_FLIGHT.has(running?.phase) && Date.now() - (running.updatedAt ?? 0) < 30 * 60_000) {
        followRelease(running);
        return;
      }
      render();
    } catch (error) {
      options.toast(error.message ?? 'تعذّر فتح النشر الآن.');
      close();
    }
  }

  /**
   * A publish already under way — started before this page was reloaded or
   * left — is followed, not offered again. ⚠️ The screen says «يمكنك إخفاء هذه
   * الشاشة؛ تستمر العملية», and reopening it showed the address form as if
   * nothing were happening (notices review, 2026-09-24). A release silent for
   * half an hour is not «under way» and does not trap the screen.
   */
  const IN_FLIGHT = new Set(['queued', 'preparing', 'building', 'migrating', 'activating']);
  /**
   * Set while a release this page did not start is followed: the steps stay
   * shut, as they do for one it did start, so a second publish cannot be
   * begun behind the first from the review step.
   */
  let following = false;
  /** The release being followed, by its name. */
  let followedId;
  function followRelease(release) {
    following = true;
    followedId = release?.id;
    const mine = session;
    session.step = 'progress';
    session.release = release;
    session.heardAt = Date.now();
    session.result = undefined;
    session.error = undefined;
    renderProgress();
    clearInterval(statusTimer);
    statusTimer = pollEvery(async () => {
      // Another site opened since: this follow is not its screen.
      if (session !== mine) {
        clearInterval(statusTimer);
        following = false;
        return;
      }
      await pollRelease();
      if (session !== mine) return;
      const phase = session.release?.phase;
      if (phase === 'live') {
        const operation = session.project.publicationOperation;
        if (operation?.id === followedId && ['queued', 'working'].includes(operation.state)) return;
        clearInterval(statusTimer);
        following = false;
        await options.refreshProjects();
        if (session !== mine) return;
        session.project = options.getProject() ?? session.project;
        session.result = { liveUrl: session.project.liveUrl ?? options.liveUrlFor(session.project.projectId) };
        renderProgress();
      } else if (phase === 'failed') {
        clearInterval(statusTimer);
        following = false;
        renderFailure();
      }
    }, 2_000);
  }

  /**
   * Back from the payment page: the launch the server keeps says what was
   * paid for and what comes next — on this device or any other. A draft an
   * older page left, naming this very payment, is honoured once.
   */
  async function resumeAfterPayment(projectId, purchaseId) {
    const project = options.getProject();
    if (!project || project.projectId !== projectId) return false;
    await load(project);
    const launch = session.launch;
    const ours = launch !== undefined && (launch.invoice?.id === purchaseId);
    const legacy = session.legacy;
    const legacyOurs = !ours && legacy?.purchaseId === purchaseId
      && Number.isFinite(legacy.createdAt) && Date.now() - legacy.createdAt <= 24 * 60 * 60_000;
    if (!ours && !legacyOurs) return false;
    concealed = false;
    showView();
    enterHistory();
    // One invoice for several things: its parts' progress, followed to the live site.
    if (ours && (launch.combined === true || !launchSettled(launch)
      && (launch.hosting?.kind === 'shared' || launch.publishUnfinished === true))) {
      void watchLaunch();
      return true;
    }
    // A private server is made and the site published on it by the platform,
    // with nobody watching; this screen only follows it.
    if ((ours && launch.hosting?.kind === 'server-new') || (legacyOurs && legacy.dedicated === true)) {
      void watchDedicated();
      return true;
    }
    // `publish` paints the progress view before its first await and owns its
    // own failure state. Let the payment-return bootstrap reveal that view
    // immediately instead of holding the sign-in gate over a minute-long
    // production build and showing only the final result.
    void continueLaunch();
    return true;
  }

  /** What follows a paid single thing: the site onto the server it chose, or published where it is. */
  async function continueLaunch() {
    if (selectedPlan()?.seatOn) {
      await seatOnServer();
      return;
    }
    await publish();
  }

  async function resumeWithDomain(projectId, domainId) {
    if (!(await options.openProject(projectId))) return false;
    const project = options.getProject();
    if (!project || project.projectId !== projectId) return false;
    concealed = false;
    showView();
    enterHistory();
    await load(project, domainId === undefined ? { addressMode: 'platform' } : { addressMode: 'owned', ownedDomainId: domainId });
    if (domainId !== undefined) {
      const ready = session.domainView?.domains?.some((domain) => domain.id === domainId
        && domain.state === 'active' && domain.dnsState === 'active');
      if (!ready) {
        options.toast('الدومين لم يكتمل تسجيله وDNS بعد.');
        close();
        return false;
      }
    }
    session.step = domainId === undefined ? 'address' : 'hosting';
    render();
    return true;
  }

  /** Drawn again from what it holds — after the owner proved their address in a dialog above it. */
  function redraw() {
    if (session && view && !view.classList.contains('hidden')) render();
  }

  /**
   * Straight to the site's server, whatever its stage — the card's badge
   * opens here: a server that stopped answering is not the address step.
   */
  async function openServer() {
    // A publish this page began is still its screen: never a second session written over it.
    if (publishing && session) return open();
    concealed = false;
    clearInterval(statusTimer);
    following = false;
    const project = options.getProject();
    if (!project) return;
    showView();
    ensureView().replaceChildren(node('div', 'publish-loading', 'نقرأ حالة خادم موقعك…'));
    try {
      await load(project, undefined);
      if (session.dedicated === undefined) {
        options.toast('تعذّر قراءة حالة خادم موقعك الآن — أعد المحاولة بعد لحظة.');
        close();
        return;
      }
      // Its server works and its delivery needs a hand: the merchant publishes, as `open` lets them — a release in flight followed first.
      if (session.dedicated.stage === 'attention' && session.dedicated.hostReady === true) {  await open();; return; }
      await watchDedicated();
    } catch (error) {
      options.toast(error.message ?? 'تعذّر فتح حالة الخادم الآن.');
      close();
    }
  }

  return { open, openServer, redraw, close, resumeAfterPayment, pendingDomainProject, resumeWithDomain };
}
