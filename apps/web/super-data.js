// The operator's data tabs (#223): «المستخدمون», «الفعاليّة», «الأخطاء».
//
// Registered with the portal (`super.js`) and reading only `/api/super/users|generations|stats|errors`, through the `api` the
// portal hands each tab (it carries the super session). Every value from the server goes into the page as text, never as
// markup. Styles are injected once, from the portal's own tokens (`--s-*`, light and dark), RTL, and laid out down to 390px.

const STYLE = `
.sd { display: grid; gap: 1rem; }
.sd h2 { margin: 0; font-size: 1.15rem; letter-spacing: -.02em; }
.sd-bar { display: flex; flex-wrap: wrap; gap: .6rem; align-items: end; }
.sd-bar label { display: grid; gap: .2rem; font-size: .8rem; font-weight: 700; color: var(--s-soft); min-width: 0; }
.sd-bar input, .sd-bar select { box-sizing: border-box; min-height: 2.6rem; padding: 0 .7rem; border: 1px solid var(--s-rule); border-radius: 10px; background: var(--s-panel); color: var(--s-ink); font: inherit; max-width: 100%; }
.sd-btn { min-height: 2.6rem; padding: 0 1rem; border: 1px solid var(--s-rule); border-radius: 999px; background: var(--s-panel); color: var(--s-ink); font: inherit; font-weight: 700; cursor: pointer; }
.sd-btn:hover:not([disabled]) { background: var(--s-ground); }
.sd-btn[disabled] { opacity: .5; cursor: default; }
.sd-btn.primary { background: var(--s-accent); border-color: var(--s-accent); color: #fff; }
.sd-scroll { overflow-x: auto; border: 1px solid var(--s-rule); border-radius: 14px; background: var(--s-panel); }
.sd table { width: 100%; border-collapse: collapse; font-size: .88rem; }
.sd th, .sd td { padding: .55rem .75rem; text-align: start; border-bottom: 1px solid var(--s-rule); vertical-align: top; }
.sd th { font-size: .75rem; color: var(--s-soft); white-space: nowrap; }
.sd tr:last-child td { border-bottom: 0; }
.sd tbody tr.sd-click { cursor: pointer; }
.sd tbody tr.sd-click:hover { background: color-mix(in srgb, var(--s-accent) 7%, transparent); }
.sd td.num, .sd th.num { text-align: end; white-space: nowrap; font-variant-numeric: tabular-nums; }
.sd .ltr { direction: ltr; unicode-bidi: plaintext; overflow-wrap: anywhere; }
.sd .muted { color: var(--s-soft); }
.sd .pill { display: inline-block; padding: .05rem .55rem; border-radius: 999px; border: 1px solid var(--s-rule); font-size: .75rem; white-space: nowrap; }
.sd .pill.ok { color: var(--s-accent); border-color: color-mix(in srgb, var(--s-accent) 50%, var(--s-rule)); }
.sd .pill.bad { color: var(--s-danger); border-color: color-mix(in srgb, var(--s-danger) 50%, var(--s-rule)); }
.sd-pager { display: flex; flex-wrap: wrap; gap: .6rem; align-items: center; justify-content: space-between; color: var(--s-soft); font-size: .85rem; }
.sd-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr)); gap: .6rem; }
.sd-card { padding: .8rem .9rem; border: 1px solid var(--s-rule); border-radius: 14px; background: var(--s-panel); }
.sd-card b { display: block; font-size: 1.35rem; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.sd-card span { font-size: .78rem; color: var(--s-soft); }
.sd-chart { padding: .8rem; border: 1px solid var(--s-rule); border-radius: 14px; background: var(--s-panel); }
.sd-chart h3 { margin: 0 0 .5rem; font-size: .9rem; }
.sd-chart svg { display: block; width: 100%; height: auto; }
.sd-legend { display: flex; flex-wrap: wrap; gap: .9rem; margin-top: .4rem; font-size: .78rem; color: var(--s-soft); }
.sd-legend i { display: inline-block; width: .7rem; height: .7rem; border-radius: 3px; margin-inline-end: .3rem; vertical-align: -1px; }
.sd-note { margin: 0; padding: .7rem .9rem; border-radius: 12px; border: 1px solid var(--s-rule); background: var(--s-panel); color: var(--s-soft); }
.sd-note[role="alert"] { color: var(--s-ink); border-color: color-mix(in srgb, var(--s-danger) 45%, var(--s-rule)); }
.sd pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; direction: ltr; text-align: left; font-size: .78rem; max-height: 16rem; overflow: auto; }
@media (max-width: 480px) { .sd-bar label { flex: 1 1 100%; } .sd-bar input, .sd-bar select { width: 100%; } .sd th, .sd td { padding: .5rem .55rem; } }
`;

const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const WHEN = new Intl.DateTimeFormat(document.documentElement.lang === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' });
const DAY = new Intl.DateTimeFormat(document.documentElement.lang === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** An element, its attributes and children; strings become text nodes, so nothing from the server is ever parsed as markup. */
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : typeof value === 'string' ? value : JSON.stringify(value));
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const when = (ms) => (typeof ms === 'number' ? WHEN.format(ms) : '—');
const money = (usd) => (typeof usd === 'number' ? `$${NUMBER.format(usd)}` : '—');
const count = (n) => (typeof n === 'number' ? NUMBER.format(n) : '—');
const seconds = (ms) => (typeof ms === 'number' ? `${NUMBER.format(ms / 1000)} ث` : '—');
const query = (params) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
};

function ensureStyle() {
  if (document.querySelector('#super-data-style') !== null) return;
  const style = document.createElement('style');
  style.id = 'super-data-style';
  style.textContent = STYLE;
  document.head.append(style);
}

function note(text, alert = false) {
  return h('p', { class: 'sd-note', role: alert ? 'alert' : 'status' }, text);
}

function field(label, control) {
  return h('label', {}, label, control);
}

function table(headers, rows, onRow) {
  const head = h('tr', {}, headers.map(([title, numeric]) => h('th', { class: numeric ? 'num' : '', scope: 'col' }, title)));
  const body = rows.map((cells) => {
    const tr = h('tr', { class: onRow === undefined ? '' : 'sd-click', tabindex: onRow === undefined ? undefined : '0' }, cells.cells.map((cell, index) => h('td', { class: headers[index]?.[1] ? 'num' : '' }, cell)));
    if (onRow !== undefined) {
      tr.addEventListener('click', () => { onRow(cells.row); });
      tr.addEventListener('keydown', (event) => { if (event.key === 'Enter') onRow(cells.row); });
    }
    return tr;
  });
  return h('div', { class: 'sd-scroll' }, h('table', {}, h('thead', {}, head), h('tbody', {}, body)));
}

function pager(state, total, reload) {
  const last = Math.max(1, Math.ceil(total / state.pageSize));
  return h('div', { class: 'sd-pager' },
    h('span', {}, `${count(total)} نتيجة — صفحة ${count(state.page)} من ${count(last)}`),
    h('span', {},
      h('button', { class: 'sd-btn', type: 'button', disabled: state.page <= 1, onclick: () => { state.page -= 1; reload(); } }, 'السابقة'),
      ' ',
      h('button', { class: 'sd-btn', type: 'button', disabled: state.page >= last, onclick: () => { state.page += 1; reload(); } }, 'التالية')));
}

const OUTCOME = { success: ['نجح', 'ok'], failure: ['فشل', 'bad'], stopped: ['أُوقف', ''], capped: ['بلغ السقف', ''], interrupted: ['انقطع', 'bad'], running: ['يعمل', ''], waiting: ['ينتظر جواب التاجر', ''] };
const ENGINE = { dsh: 'المحرّك الجديد', 'kimi-code': 'Kimi Code', express: 'المحرّك الأساسيّ' };
const METHOD = { password: 'كلمة مرور', google: 'Google' };

function outcomePill(outcome) {
  const [label, tone] = OUTCOME[outcome] ?? [outcome, ''];
  return h('span', { class: `pill ${tone}` }, label);
}

function sourceOf(user) {
  const signup = user.signup;
  const parts = [];
  if (signup?.utm?.source) parts.push(signup.utm.source);
  if (signup?.utm?.campaign) parts.push(signup.utm.campaign);
  if (signup?.referrer) {
    try { parts.push(new URL(signup.referrer).hostname); } catch { parts.push(signup.referrer); }
  }
  return parts.length === 0 ? '—' : parts.join(' · ');
}

// ——— المستخدمون ———

function usersTab(container, api) {
  const state = { q: '', sort: 'created', order: 'desc', page: 1, pageSize: 25 };
  const out = h('div', { class: 'sd' });
  container.replaceChildren(out);

  async function drill(user) {
    const gen = { page: 1, pageSize: 25 };
    const holder = h('div', { class: 'sd' });
    out.replaceChildren(h('div', { class: 'sd-bar' }, h('button', { class: 'sd-btn', type: 'button', onclick: list }, '→ كل المستخدمين'), h('h2', {}, h('span', { class: 'ltr' }, user.email))), holder);
    async function load() {
      holder.replaceChildren(note('جارٍ التحميل…'));
      try {
        const body = await api(`/api/super/users/${encodeURIComponent(user.userId)}/generations${query({ page: gen.page, pageSize: gen.pageSize })}`);
        const rows = body.generations.map((row) => ({ row, cells: [when(row.startedAt), outcomePill(row.outcome), ENGINE[row.engine] ?? row.engine, row.tierId ?? '—', seconds(row.durationMs), money(row.costUsd), money(row.revenueUsd), count(row.chargedUnits), h('span', { class: 'ltr muted' }, row.projectId)] }));
        holder.replaceChildren(
          body.total === 0 ? note('لا توليدات لهذا الحساب بعد.') : table([['البداية'], ['النتيجة'], ['المحرّك'], ['الشريحة'], ['المدّة', true], ['التكلفة', true], ['الإيراد', true], ['المخصوم', true], ['المشروع']], rows),
          body.total === 0 ? '' : pager(gen, body.total, load));
      } catch (error) {
        holder.replaceChildren(note(error.message, true));
      }
    }
    await load();
  }

  async function list() {
    const search = h('input', { type: 'search', value: state.q, placeholder: 'جزء من البريد', 'aria-label': 'بحث بالبريد', dir: 'ltr' });
    const sort = h('select', { 'aria-label': 'الترتيب' },
      [['created:desc', 'الأحدث تسجيلًا'], ['created:asc', 'الأقدم تسجيلًا'], ['email:asc', 'البريد (أ ← ي)'], ['email:desc', 'البريد (ي ← أ)']].map(([value, label]) => h('option', { value, selected: value === `${state.sort}:${state.order}` }, label)));
    const holder = h('div', { class: 'sd' });
    const apply = () => { state.q = search.value.trim(); [state.sort, state.order] = sort.value.split(':'); state.page = 1; void load(); };
    out.replaceChildren(h('div', { class: 'sd-bar', role: 'search' }, field('بحث', search), field('ترتيب', sort), h('button', { class: 'sd-btn primary', type: 'button', onclick: apply }, 'بحث')), holder);
    search.addEventListener('keydown', (event) => { if (event.key === 'Enter') apply(); });
    sort.addEventListener('change', apply);
    async function load() {
      holder.replaceChildren(note('جارٍ التحميل…'));
      try {
        const body = await api(`/api/super/users${query({ q: state.q, sort: state.sort, order: state.order, page: state.page, pageSize: state.pageSize })}`);
        const rows = body.users.map((user) => ({ row: user, cells: [
          h('span', { class: 'ltr' }, user.email),
          `${METHOD[user.signupMethod] ?? user.signupMethod} — ${sourceOf(user)}`,
          when(user.createdAt), when(user.lastSeenAt), money(user.balance), count(user.projects), count(user.generations), money(user.costUsd), money(user.revenueUsd),
        ] }));
        holder.replaceChildren(
          body.total === 0 ? note('لا حسابات مطابقة.') : table([['البريد'], ['التسجيل والمصدر'], ['وقت التسجيل'], ['آخر ظهور'], ['الرصيد', true], ['المشاريع', true], ['التوليدات', true], ['التكلفة', true], ['الإيراد', true]], rows, drill),
          body.total === 0 ? '' : pager(state, body.total, load),
          note('«آخر ظهور» بدقّة عشر دقائق. الإيراد ما حُصّل من العميل على الاستخدام، والتكلفة ما دفعته المنصّة للمزوّد.'));
      } catch (error) {
        holder.replaceChildren(note(error.message, true));
      }
    }
    await load();
  }
  return list();
}

// ——— الفعاليّة ———

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  for (const child of children) if (child) node.append(child);
  return node;
}

/** Stacked bars per day: ended successfully, and the rest. Inline SVG, no library. */
function barChart(days) {
  const width = 640, height = 190, left = 8, bottom = 22, top = 8;
  const max = Math.max(1, ...days.map((day) => day.generations));
  const slot = (width - left * 2) / Math.max(1, days.length);
  const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'التوليدات اليوميّة' });
  root.append(svg('line', { x1: left, x2: width - left, y1: height - bottom, y2: height - bottom, stroke: 'var(--s-rule)' }));
  days.forEach((day, index) => {
    const x = left + index * slot + slot * 0.12;
    const w = Math.max(1, slot * 0.76);
    const ok = ((day.succeeded ?? 0) / max) * (height - bottom - top);
    const rest = ((day.generations - day.succeeded) / max) * (height - bottom - top);
    const title = svg('title', {});
    title.textContent = `${day.day}: ${day.generations} توليد، نجح ${day.succeeded}`;
    const bar = svg('g', {}, title,
      svg('rect', { x, y: height - bottom - ok, width: w, height: ok, fill: 'var(--s-accent)', rx: 2 }),
      svg('rect', { x, y: height - bottom - ok - rest, width: w, height: rest, fill: 'var(--s-danger)', opacity: .55, rx: 2 }));
    root.append(bar);
    if (index === 0 || index === days.length - 1 || index % Math.ceil(days.length / 6) === 0) {
      const label = svg('text', { x: x + w / 2, y: height - 6, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--s-soft)' });
      label.textContent = DAY.format(Date.parse(day.day));
      root.append(label);
    }
  });
  return root;
}

/** Two lines over the range: revenue and cost, dollars per day. */
function lineChart(days) {
  const width = 640, height = 170, left = 8, bottom = 22, top = 10;
  const max = Math.max(0.01, ...days.map((day) => Math.max(day.revenueUsd, day.costUsd)));
  const step = (width - left * 2) / Math.max(1, days.length - 1);
  const point = (index, value) => `${(left + index * step).toFixed(1)},${(height - bottom - (value / max) * (height - bottom - top)).toFixed(1)}`;
  const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'الإيراد والتكلفة اليوميّان' });
  root.append(svg('line', { x1: left, x2: width - left, y1: height - bottom, y2: height - bottom, stroke: 'var(--s-rule)' }));
  for (const [key, color] of [['costUsd', 'var(--s-danger)'], ['revenueUsd', 'var(--s-accent)']]) {
    root.append(svg('polyline', { points: days.map((day, index) => point(index, day[key])).join(' '), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  }
  const top1 = svg('text', { x: left, y: top + 2, 'font-size': 10, fill: 'var(--s-soft)' });
  top1.textContent = money(max);
  root.append(top1);
  return root;
}

async function activityTab(container, api) {
  const out = h('div', { class: 'sd' });
  container.replaceChildren(out);
  const range = h('select', { 'aria-label': 'المدّة' }, [['7', 'آخر ٧ أيّام'], ['30', 'آخر ٣٠ يومًا'], ['90', 'آخر ٩٠ يومًا']].map(([value, label]) => h('option', { value, selected: value === '30' }, label)));
  const holder = h('div', { class: 'sd' });
  out.replaceChildren(h('div', { class: 'sd-bar' }, field('المدّة', range)), holder);
  async function load() {
    holder.replaceChildren(note('جارٍ التحميل…'));
    try {
      const to = new Date().toISOString().slice(0, 10);
      const from = new Date(Date.now() - (Number(range.value) - 1) * 86_400_000).toISOString().slice(0, 10);
      const { days } = await api(`/api/super/stats/daily${query({ from, to })}`);
      const sum = (key) => days.reduce((total, day) => total + day[key], 0);
      const ended = sum('ended');
      const durations = days.filter((day) => day.medianMs !== null).map((day) => day.medianMs).toSorted((a, b) => a - b);
      const medianOfDays = durations.length === 0 ? null : durations[Math.floor(durations.length / 2)];
      const succeeded = sum('succeeded');
      const generations = sum('generations');
      const cards = [
        ['التوليدات', count(generations)],
        ['نسبة النجاح', ended === 0 ? '—' : `${NUMBER.format((succeeded / ended) * 100)}٪`],
        ['وسيط المدّة', seconds(medianOfDays)],
        ['التكلفة', money(sum('costUsd'))],
        ['الإيراد', money(sum('revenueUsd'))],
        ['الربح', money(sum('profitUsd'))],
        ['مستخدمون جدد', count(sum('newUsers'))],
        ['نشطون (أطلقوا توليدًا) يوميًّا', count(Math.max(0, ...days.map((day) => day.activeUsers)))],
      ];
      holder.replaceChildren(
        h('div', { class: 'sd-cards' }, cards.map(([label, value]) => h('div', { class: 'sd-card' }, h('b', {}, value), h('span', {}, label)))),
        h('div', { class: 'sd-chart' }, h('h3', {}, 'التوليدات في اليوم'), barChart(days),
          h('div', { class: 'sd-legend' }, h('span', {}, h('i', { style: 'background: var(--s-accent)' }), 'نجح'), h('span', {}, h('i', { style: 'background: var(--s-danger); opacity: .55' }), 'غير ذلك'))),
        h('div', { class: 'sd-chart' }, h('h3', {}, 'الإيراد والتكلفة في اليوم'), lineChart(days),
          h('div', { class: 'sd-legend' }, h('span', {}, h('i', { style: 'background: var(--s-accent)' }), 'الإيراد'), h('span', {}, h('i', { style: 'background: var(--s-danger)' }), 'التكلفة'))),
        note('الأيّام بالتوقيت العالميّ. «نشط» = بدأ توليدًا في ذلك اليوم. نسبة النجاح من التوليدات التي انتهت (لا المقطوعة ولا الجارية).'));
    } catch (error) {
      holder.replaceChildren(note(error.message, true));
    }
  }
  range.addEventListener('change', load);
  await load();
}

// ——— الأخطاء ———

const KIND = { server: 'الخادم', generation: 'التوليد', provider: 'المزوّد', client: 'الصفحة' };

async function errorsTab(container, api) {
  const state = { kind: '', user: '', project: '', from: '', to: '', page: 1, pageSize: 25 };
  const out = h('div', { class: 'sd' });
  container.replaceChildren(out);
  const kind = h('select', { 'aria-label': 'النوع' }, [['', 'كل الأنواع'], ...Object.entries(KIND)].map(([value, label]) => h('option', { value }, label)));
  const user = h('input', { type: 'text', placeholder: 'u_…', dir: 'ltr', 'aria-label': 'معرّف المستخدم' });
  const project = h('input', { type: 'text', placeholder: 'p_…', dir: 'ltr', 'aria-label': 'معرّف المشروع' });
  const from = h('input', { type: 'date', 'aria-label': 'من' });
  const to = h('input', { type: 'date', 'aria-label': 'إلى' });
  const holder = h('div', { class: 'sd' });
  const apply = () => { Object.assign(state, { kind: kind.value, user: user.value.trim(), project: project.value.trim(), from: from.value, to: to.value, page: 1 }); void load(); };
  out.replaceChildren(h('div', { class: 'sd-bar', role: 'search' }, field('النوع', kind), field('المستخدم', user), field('المشروع', project), field('من', from), field('إلى', to), h('button', { class: 'sd-btn primary', type: 'button', onclick: apply }, 'تصفية')), holder);
  async function load() {
    holder.replaceChildren(note('جارٍ التحميل…'));
    try {
      const body = await api(`/api/super/errors${query({ kind: state.kind, user: state.user, project: state.project, from: state.from, to: state.to, page: state.page, pageSize: state.pageSize })}`);
      const rows = body.errors.map((row) => {
        const details = row.detail === undefined ? undefined : h('details', {}, h('summary', {}, 'تفاصيل'), h('pre', {}, row.detail));
        return { row, cells: [when(row.lastAt), h('span', { class: 'pill' }, KIND[row.kind] ?? row.kind), count(row.count), h('div', {}, h('div', { class: 'ltr' }, row.message), details),
          h('span', { class: 'ltr muted' }, row.userId ?? '—'), h('span', { class: 'ltr muted' }, row.projectId ?? '—')] };
      });
      holder.replaceChildren(
        body.total === 0 ? note('لا أخطاء مطابقة.') : table([['آخر مرّة'], ['النوع'], ['المرّات', true], ['الرسالة'], ['المستخدم'], ['المشروع']], rows),
        body.total === 0 ? '' : pager(state, body.total, load),
        note('تُحجب الأسرار والبريد والرموز قبل الحفظ، وتُجمع الأخطاء المتشابهة في سطرٍ بعدّاد، وتُحذف بعد ٩٠ يومًا.'));
    } catch (error) {
      holder.replaceChildren(note(error.message, true));
    }
  }
  await load();
}

ensureStyle();
window.SuperPortal.registerTab({ id: 'data-users', title: 'المستخدمون', render: usersTab });
window.SuperPortal.registerTab({ id: 'data-activity', title: 'الفعاليّة', render: activityTab });
window.SuperPortal.registerTab({ id: 'data-errors', title: 'الأخطاء', render: errorsTab });
