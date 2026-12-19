// The operator's billing tab (#222): the unit a balance is shown in, the global margin, the top-up packages, the history of
// changes, and an account's balance and statement with what each line cost and earned.
//
// Registered with the portal (`super.js`) the way every tab is. Real money (a package's price) is dollars always; only a
// balance — what an account holds, what is credited or debited, what a package adds — follows the chosen unit (ADR 0020).
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { el, UI_LOCALE } from './dom.js';

const UNITS_PER_USD = 1000;
const WORD = 'نقطة';
const LTR = '⁦';
const POP = '⁩';

/** Real money, in dollars: a package's price, a cost. */
export function usd(units) {
  const n = Number(units ?? 0);
  const dollars = Math.abs(n) / UNITS_PER_USD;
  const digits = dollars < 1 && Math.round(n) % 10 !== 0 ? 3 : 2;
  return `${LTR}${n < 0 ? '-' : ''}$${dollars.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}${POP}`;
}

/** A balance figure in the unit the settings say: the same writer as the platform's (`formatBalance`). */
export function balance(units, display) {
  if (display.unit !== 'points') return usd(units);
  const shown = Math.round((Number(units ?? 0) * display.pointsPerUsd) / UNITS_PER_USD);
  return `${LTR}${shown < 0 ? '-' : ''}${Math.abs(shown).toLocaleString('en-US')}${POP} ${WORD}`;
}

/** What an operator typed, as stored units: the inverse of `balance`. */
export function toUnits(amount, unit, pointsPerUsd) {
  return Math.round(unit === 'points' ? (amount * UNITS_PER_USD) / pointsPerUsd : amount * UNITS_PER_USD);
}

const STYLE = `
.bill { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; max-width: 60rem; margin-inline: auto; }
.bill section { box-sizing: border-box; min-width: 0; padding: 1rem; border: 1px solid var(--s-rule, var(--rule)); border-radius: 18px; background: var(--s-panel, var(--panel)); }
.bill h2 { margin: 0 0 .75rem; font-size: 1.1rem; letter-spacing: -.02em; }
.bill h3 { margin: 1rem 0 .4rem; font-size: .95rem; }
.bill label { display: grid; gap: .25rem; font-weight: 700; font-size: .85rem; min-width: 0; }
.bill input, .bill select { box-sizing: border-box; width: 100%; min-height: 2.75rem; padding: 0 .75rem; border: 1px solid var(--s-rule, var(--rule)); border-radius: 12px; background: var(--s-ground, var(--ground)); color: inherit; font: inherit; }
.bill input:focus-visible, .bill select:focus-visible, .bill button:focus-visible { outline: 3px solid color-mix(in srgb, var(--s-accent, var(--accent)) 45%, transparent); outline-offset: 2px; }
.bill .row { display: grid; gap: .75rem; grid-template-columns: repeat(auto-fit, minmax(10.5rem, 1fr)); align-items: end; }
.bill .pack { display: grid; gap: .5rem; grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr)); align-items: end; padding: .75rem 0; border-top: 1px solid var(--s-rule, var(--rule)); }
.bill .pack .check { display: flex; align-items: center; gap: .5rem; min-height: 2.75rem; }
.bill .pack .check input { width: 1.25rem; min-height: 1.25rem; }
.bill .hint { margin: .25rem 0 0; color: var(--s-soft, var(--ink-soft)); font-size: .85rem; font-weight: 400; overflow-wrap: anywhere; }
.bill .example { margin: .6rem 0 0; padding: .6rem .8rem; border-radius: 12px; background: var(--s-ground, var(--ground)); font-weight: 700; }
.bill button { min-height: 2.75rem; padding: 0 1.1rem; border: 1px solid var(--s-rule, var(--rule)); border-radius: 12px; background: transparent; color: inherit; font: inherit; font-weight: 800; cursor: pointer; }
.bill button.primary { border-color: transparent; background: var(--s-accent, var(--accent)); color: #fff; }
.bill button[disabled] { opacity: .6; cursor: progress; }
.bill .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .9rem; }
.bill .note { margin: .6rem 0 0; padding: .6rem .8rem; border-radius: 12px; border: 1px solid var(--s-rule, var(--rule)); }
.bill .note.bad { border-color: color-mix(in srgb, var(--s-danger, var(--danger)) 50%, var(--s-rule, var(--rule))); background: color-mix(in srgb, var(--s-danger, var(--danger)) 8%, var(--s-panel, var(--panel))); }
.bill .tablewrap { overflow-x: auto; }
.bill table { width: 100%; border-collapse: collapse; font-size: .85rem; }
.bill th, .bill td { padding: .45rem .5rem; text-align: start; border-bottom: 1px solid var(--s-rule, var(--rule)); white-space: nowrap; }
.bill td.num { font-variant-numeric: tabular-nums; direction: ltr; text-align: end; }
.bill .up { color: var(--s-accent, var(--accent)); }
.bill .down { color: var(--s-danger, var(--danger)); }
.bill fieldset { margin: 0; padding: 0; border: 0; display: flex; gap: 1rem; flex-wrap: wrap; }
.bill fieldset label { display: flex; align-items: center; gap: .4rem; font-weight: 600; }
.bill fieldset input { width: auto; min-height: 1.25rem; }
`;

function field(label, input, hint) {
  const wrap = el('label', '', label);
  wrap.append(input);
  if (hint !== undefined) wrap.append(hint);
  return wrap;
}

function input(type, value, attrs = {}) {
  const node = el('input');
  node.type = type;
  node.value = String(value);
  for (const [name, v] of Object.entries(attrs)) node.setAttribute(name, String(v));
  return node;
}

const when = (at) => new Date(at).toLocaleString(UI_LOCALE, { dateStyle: 'medium', timeStyle: 'short' });

function notice(box, message, bad = false) {
  box.className = bad ? 'note bad' : 'note';
  box.textContent = message;
  box.setAttribute('role', bad ? 'alert' : 'status');
  box.hidden = message === '';
}

/** The settings section: read, edit against the revision read, save. */
function settingsSection(api, onChange) {
  const section = el('section');
  section.append(el('h2', '', 'إعدادات الفوترة'));
  const note = el('p');
  note.hidden = true;
  const body = el('div');
  const history = el('div');
  section.append(body, note, history);
  let revision = 0;

  async function load() {
    const answer = await api('/api/super/billing/settings');
    revision = answer.revision;
    draw(answer);
    onChange(answer.settings);
    const past = await api('/api/super/billing/history').catch(() => ({ history: [] }));
    drawHistory(past.history);
  }

  function draw({ settings, limits }) {
    const unit = el('select');
    for (const [value, text] of [['usd', 'دولار'], ['points', 'نقاط']]) unit.append(Object.assign(el('option', '', text), { value }));
    unit.value = settings.displayUnit;
    const rate = input('number', settings.pointsPerUsd, { min: 1, step: 1, inputmode: 'numeric', dir: 'ltr' });
    const markup = input('number', settings.globalMarkup, { min: limits.minMarkup, max: limits.maxMarkup, step: 0.01, inputmode: 'decimal', dir: 'ltr' });
    const example = el('p', 'example');
    // Exchange rates for the local figure beside a dollar price (#253). Empty keeps the table's rate.
    const rates = el('div', 'row');
    const rateFields = {};
    for (const [code, base] of Object.entries(limits.tableRates ?? {})) {
      const band = limits.rateBand ?? 1.25;
      const box = input('number', settings.displayRates?.[code] ?? '', { min: base / band, max: base * band, step: 'any', inputmode: 'decimal', dir: 'ltr', placeholder: String(base) });
      rateFields[code] = box;
      rates.append(field(`1 $ = ${code}`, box));
    }
    const packs = el('div');
    const rows = [];
    const display = () => ({ unit: unit.value, pointsPerUsd: Math.max(1, Number(rate.value) || 1) });
    const refresh = () => {
      const m = Number(markup.value);
      example.textContent = Number.isFinite(m) ? `طلب يكلّفنا ${usd(UNITS_PER_USD)} يُخصم ${balance(Math.round(m * UNITS_PER_USD), display())}` : 'اكتب هامشًا صالحًا';
      for (const row of rows) row.hint.textContent = `يصل ${balance(Number(row.units.value) || 0, display())}`;
    };
    for (const pack of settings.topUps) addPack(pack);
    function addPack(pack, fresh = false) {
      const id = fresh ? input('text', '', { dir: 'ltr', placeholder: 'top-100', maxlength: 32 }) : input('text', pack.id, { dir: 'ltr', readonly: true });
      const label = input('text', pack.label, { maxlength: 80 });
      const price = input('number', pack.priceUsd, { min: 0.01, step: 0.01, dir: 'ltr', inputmode: 'decimal' });
      const units = input('number', pack.units, { min: 1, step: 1, dir: 'ltr', inputmode: 'numeric' });
      const enabled = input('checkbox', '', {});
      enabled.checked = pack.enabled;
      const hint = el('span', 'hint');
      const check = el('label', 'check');
      check.append(enabled, 'مفعّلة');
      const box = el('div', 'pack');
      box.append(field('المعرّف', id), field('الاسم', label), field('السعر بالدولار (يُدفع حقيقةً)', price), field('المقدار (وحدات مخزّنة)', units, hint), check);
      packs.append(box);
      rows.push({ id, label, price, units, enabled, hint });
      for (const node of [units]) node.addEventListener('input', refresh);
    }
    for (const node of [unit, rate, markup]) node.addEventListener('input', refresh);
    const add = el('button', '', 'إضافة باقة');
    add.type = 'button';
    add.addEventListener('click', () => { addPack({ label: '', priceUsd: 10, units: 10_000, enabled: false }, true); refresh(); });
    const save = el('button', 'primary', 'حفظ');
    save.type = 'button';
    save.addEventListener('click', async () => {
      save.disabled = true;
      try {
        const next = {
          displayUnit: unit.value,
          pointsPerUsd: Number(rate.value),
          globalMarkup: Number(markup.value),
          topUps: rows.map((row) => ({ id: row.id.value.trim(), label: row.label.value.trim(), priceUsd: Number(row.price.value), units: Number(row.units.value), enabled: row.enabled.checked })),
        };
        const chosen = Object.entries(rateFields).filter(([, box]) => box.value.trim() !== '').map(([code, box]) => [code, Number(box.value)]);
        if (chosen.length > 0) next.displayRates = Object.fromEntries(chosen);
        await api('/api/super/billing/settings', { method: 'PUT', body: { settings: next, expectedRevision: revision } });
        notice(note, 'حُفظت الإعدادات. تسري على الطلبات القادمة فقط.');
        await load();
      } catch (error) {
        notice(note, error.status === 409 ? `${error.message} (اضغط «تحميل من جديد»)` : error.message, true);
      } finally {
        save.disabled = false;
      }
    });
    const reload = el('button', '', 'تحميل من جديد');
    reload.type = 'button';
    reload.addEventListener('click', () => { load().catch((error) => { notice(note, error.message, true); }); });
    const actions = el('div', 'actions');
    actions.append(save, add, reload);
    const top = el('div', 'row');
    top.append(
      field('وحدة عرض الرصيد', unit, el('span', 'hint', 'تغيّر ما يُكتب للتاجر، لا أيّ رقمٍ مخزَّن. المال الحقيقيّ بالدولار دائمًا.')),
      field('سعر النقطة (نقطة لكلّ دولار)', rate),
      field('الهامش العامّ (للطلبات بلا شريحة)', markup, el('span', 'hint', 'يُجمَّد على الطلب عند قبوله. هوامش الشرائح تُعدَّل من شاشة المستويات.')),
    );
    body.replaceChildren(top, example, el('h3', '', 'أسعار الصرف للعرض'), el('p', 'hint', 'الرقم المحلّي يُكتب بجانب السعر بالدولار ولا يُخصم به. اترك الحقل فارغًا ليبقى السعر المعروف.'), rates, el('h3', '', 'باقات الشحن'), el('p', 'hint', 'لا تُحذف باقة؛ تُعطَّل. المقدار يُجمَّد على الشراء عند إنشائه.'), packs, actions);
    refresh();
  }

  function drawHistory(list) {
    history.replaceChildren(el('h3', '', 'آخر التغييرات'));
    if (list.length === 0) { history.append(el('p', 'hint', 'لا تغييرات بعد.')); return; }
    const wrap = el('div', 'tablewrap');
    const table = el('table');
    const head = el('tr');
    for (const text of ['المراجعة', 'الوقت', 'الحساب', 'الهامش', 'الوحدة']) head.append(el('th', '', text));
    table.append(head);
    for (const change of list.slice(0, 10)) {
      const tr = el('tr');
      tr.append(el('td', 'num', String(change.revision)), el('td', '', when(change.at)), el('td', 'num', change.actor), el('td', 'num', `${String(change.before.globalMarkup)} → ${String(change.after.globalMarkup)}`), el('td', '', `${change.before.displayUnit} → ${change.after.displayUnit}`));
      table.append(tr);
    }
    wrap.append(table);
    history.append(wrap);
  }

  return { section, load };
}

/** The accounts section: search by address, credit or debit in the chosen unit, and the statement with cost and profit. */
function accountSection(api, getDisplay) {
  const section = el('section');
  section.append(el('h2', '', 'حساب'));
  const email = input('email', '', { dir: 'ltr', autocomplete: 'off', placeholder: 'name@example.com' });
  const find = el('button', 'primary', 'بحث');
  find.type = 'button';
  const note = el('p');
  note.hidden = true;
  const panel = el('div');
  const search = el('div', 'row');
  search.append(field('بريد الحساب', email), find);
  section.append(search, note, panel);

  async function open(account) {
    const display = getDisplay();
    const head = el('p', 'example');
    head.append(`${account.email} — الرصيد ${balance(account.balance, display)}`);
    const amount = input('number', '', { step: 'any', dir: 'ltr', inputmode: 'decimal', placeholder: 'موجب شحن، سالب خصم' });
    const radios = el('fieldset');
    const unit = { value: display.unit };
    for (const [value, text] of [['usd', 'دولار'], ['points', 'نقاط']]) {
      const radio = input('radio', value, { name: 'bill-unit' });
      radio.checked = value === display.unit;
      radio.addEventListener('change', () => { unit.value = value; });
      const label = el('label');
      label.append(radio, text);
      radios.append(label);
    }
    const reason = el('select');
    for (const [value, text] of [['adjust', 'تعديل'], ['refund', 'استرداد']]) reason.append(Object.assign(el('option', '', text), { value }));
    const why = input('text', '', { maxlength: 200, placeholder: 'يقرؤه التاجر في كشفه' });
    const apply = el('button', 'primary', 'نفّذ');
    apply.type = 'button';
    const result = el('p');
    result.hidden = true;
    apply.addEventListener('click', async () => {
      apply.disabled = true;
      try {
        const answer = await api(`/api/super/accounts/${encodeURIComponent(account.userId)}/adjust`, {
          method: 'POST', body: { amount: Number(amount.value), unit: unit.value, reason: reason.value, note: why.value },
        });
        notice(result, `نُفّذ: ${balance(answer.units, getDisplay())}`);
        const fresh = await api(`/api/super/accounts?email=${encodeURIComponent(account.email)}`);
        await open(fresh.account);
      } catch (error) {
        notice(result, error.message, true);
      } finally {
        apply.disabled = false;
      }
    });
    const form = el('div', 'row');
    form.append(field('المبلغ', amount), radios, field('النوع', reason), field('السبب', why), apply);
    const statement = el('div');
    panel.replaceChildren(head, form, result, el('h3', '', 'الكشف'), statement);
    await drawStatement(account, statement, undefined, true);
  }

  async function drawStatement(account, host, before, fresh = false) {
    const page = await api(`/api/super/accounts/${encodeURIComponent(account.userId)}/statement${before === undefined ? '' : `?before=${String(before)}`}`);
    const display = getDisplay();
    let table = host.querySelector('table');
    if (fresh || table === null) {
      host.replaceChildren();
      const wrap = el('div', 'tablewrap');
      table = el('table');
      const head = el('tr');
      for (const text of ['الوقت', 'السبب', 'المخصوم/المضاف', 'التكلفة', 'الربح', 'الرصيد بعده', 'النموذج']) head.append(el('th', '', text));
      table.append(head);
      wrap.append(table);
      host.append(wrap);
    }
    for (const row of page.rows) {
      const tr = el('tr');
      const money = el('td', `num ${row.units > 0 ? 'up' : 'down'}`, `${row.units > 0 ? '+' : ''}${balance(row.units, display)}`);
      tr.append(
        el('td', '', when(row.at)),
        el('td', '', [row.reason, row.note, row.projectId].filter(Boolean).join(' · ')),
        money,
        el('td', 'num', row.costUsd === undefined ? '' : usd(Math.round(row.costUsd * UNITS_PER_USD * 1000) / 1000)),
        el('td', 'num', row.profitUnits === undefined ? '' : balance(row.profitUnits, display)),
        el('td', 'num', balance(row.balanceAfter, display)),
        el('td', 'num', [row.provider, row.model].filter(Boolean).join(' / ')),
      );
      table.append(tr);
    }
    host.querySelector('.more')?.remove();
    if (page.next !== undefined) {
      const more = el('button', 'more', 'عرض المزيد');
      more.type = 'button';
      more.addEventListener('click', () => { drawStatement(account, host, page.next).catch((error) => { notice(note, error.message, true); }); });
      host.append(more);
    }
  }

  find.addEventListener('click', async () => {
    find.disabled = true;
    notice(note, '');
    try {
      const found = await api(`/api/super/accounts?email=${encodeURIComponent(email.value.trim())}`);
      await open(found.account);
    } catch (error) {
      panel.replaceChildren();
      notice(note, error.message, true);
    } finally {
      find.disabled = false;
    }
  });
  email.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); find.click(); } });
  return { section };
}

window.SuperPortal.registerTab({
  id: 'billing',
  title: 'الفوترة',
  async render(container, api) {
    if (!document.querySelector('#super-billing-style')) {
      const style = el('style');
      style.id = 'super-billing-style';
      style.textContent = STYLE;
      document.head.append(style);
    }
    let display = { unit: 'usd', pointsPerUsd: 1000 };
    const settings = settingsSection(api, (value) => { display = { unit: value.displayUnit, pointsPerUsd: value.pointsPerUsd }; });
    const accounts = accountSection(api, () => display);
    const root = el('div', 'bill');
    root.append(settings.section, accounts.section);
    container.replaceChildren(root);
    await settings.load();
  },
});
