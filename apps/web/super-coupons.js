// Moved from the customer's page into the operator's portal (#221): the same screen and sentences, on `/api/super/*`.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, act, toast, money, field, registerTab } from './super-kit.js';
// oxlint-disable-next-line import/extensions
import { UI_LOCALE } from './dom.js';

/** Discount codes: made and stopped where the operator is. */
async function render(sheet) {
  sheet.append(Object.assign(document.createElement('h2'), { textContent: 'أكواد الخصم' }));

  const form = document.createElement('div');
  form.style.cssText = 'display:grid;gap:.5rem;margin-block-end:.9rem';
  const codeField = field('الكود (اتركه فارغًا ليُولَّد)');
  const percentField = field('نسبة الخصم ٪', 'number');
  const amountField = field('أو خصمٌ بالدولار', 'number');
  const usesField = field('أقصى عدد استخدامات', 'number');
  /**
   * The last day it works, by this browser's own calendar — sent as the
   * instant that day ends, so a code made «حتّى الخامس» is still good all
   * through the fifth. Left empty it never expires, as before.
   */
  const untilField = field('ينتهي يوم', 'date');
  // A date input shows no placeholder, so its own words go beside it.
  const untilRow = document.createElement('label');
  untilRow.style.cssText = 'display:grid;gap:.25rem;font-size:.82rem;opacity:.8';
  untilRow.append(
    Object.assign(document.createElement('span'), { textContent: 'آخر يوم يعمل فيه (اتركه فارغًا ليبقى دائمًا)' }),
    untilField,
  );
  const noteField = field('ملاحظة لك وحدك');
  const make = Object.assign(document.createElement('button'), {
    className: 'primary',
    textContent: 'أنشئ الكود',
  });
  /**
   * What the code may be spent on. Hosting is ticked by default, which is
   * what every code meant before this row existed; domains never is — a
   * domain code is paid to the registrar from the platform's own account on
   * every use, so it is a choice made by hand or not at all.
   */
  const scopes = document.createElement('fieldset');
  scopes.style.cssText = 'display:flex;gap:1rem;flex-wrap:wrap;border:1px solid var(--line);border-radius:.5rem;padding:.4rem .7rem';
  scopes.append(Object.assign(document.createElement('legend'), { textContent: 'يُصرف على' }));
  const scopeBoxes = [
    ['hosting', 'الاستضافة', true],
    ['points', 'الرصيد', false],
    ['domains', 'الدومينات', false],
    // Like a domain, a server is paid to its provider from the platform's own
    // account on every use — never ticked by default.
    ['servers', 'الخوادم', false],
  ].map(([value, label, on]) => {
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', value, checked: on });
    const wrap = document.createElement('label');
    wrap.style.cssText = 'display:flex;gap:.3rem;align-items:center';
    wrap.append(box, label);
    scopes.append(wrap);
    return box;
  });
  /**
   * One tick for the launch invoice as a whole: what a launch can hold —
   * hosting, a name, a server — in one choice, so a code made for «the
   * invoice» is not a code that quietly covers only the hosting. Points are
   * left out on purpose: a build top-up is a product of its own (ADR 0001),
   * ticked by hand. The two boxes that cost the platform money on every use
   * say so beside them, ticked here or by hand.
   */
  const WHOLE_INVOICE = ['hosting', 'domains', 'servers'];
  const wholeBox = Object.assign(document.createElement('input'), { type: 'checkbox' });
  const wholeLabel = document.createElement('label');
  wholeLabel.style.cssText = 'display:flex;gap:.3rem;align-items:center;font-weight:600;flex-basis:100%';
  wholeLabel.append(wholeBox, 'إجمالي فاتورة الإطلاق (الاستضافة + الدومينات + الخوادم)');
  const costNote = Object.assign(document.createElement('small'), {
    textContent: 'كل استخدام لهذا الكود يدفع المنصة ثمن الدومين/الخادم من حسابها.',
  });
  costNote.style.cssText = 'flex-basis:100%;color:var(--warn,#b45309)';
  const boxOf = (scope) => scopeBoxes.find((box) => box.value === scope);
  const syncWhole = () => {
    wholeBox.checked = WHOLE_INVOICE.every((scope) => boxOf(scope).checked);
    costNote.hidden = !(boxOf('domains').checked || boxOf('servers').checked);
  };
  wholeBox.onchange = () => {
    for (const scope of WHOLE_INVOICE) boxOf(scope).checked = wholeBox.checked;
    syncWhole();
  };
  for (const box of scopeBoxes) box.onchange = syncWhole;
  scopes.querySelector('legend').after(wholeLabel);
  scopes.append(costNote);
  syncWhole();
  form.append(codeField, percentField, amountField, usesField, untilRow, scopes, noteField, make);
  sheet.append(form);

  const list = document.createElement('div');
  list.style.cssText = 'display:grid;gap:.4rem';
  sheet.append(list);

  const draw = async () => {
    const answer = await api('/api/super/coupons').catch((error) => ({ error: error.message }));
    list.replaceChildren();
    if (answer.error) {
      list.append(
        Object.assign(document.createElement('div'), {
          textContent: answer.error,
          style: 'color:var(--danger)',
        }),
      );
      return;
    }
    for (const c of answer.coupons ?? []) {
      const row = document.createElement('div');
      row.style.cssText =
        'display:flex;gap:.5rem;align-items:center;border:1px solid var(--line);border-radius:.5rem;padding:.45rem .6rem';
      const off = c.percentOff ? `${c.percentOff.toLocaleString(UI_LOCALE)}٪` : money(c.amountOff ?? 0);
      const used = `${(c.redemptions ?? 0).toLocaleString(UI_LOCALE)}${
        c.maxRedemptions ? `/${c.maxRedemptions.toLocaleString(UI_LOCALE)}` : ''
      }`;
      // Every scope `coupons.ts` sells: a name missing here read as the raw English word on the row.
      const scopeNames = { hosting: 'استضافة', points: 'رصيد', domains: 'دومينات', servers: 'خوادم' };
      const covers = (c.scopes ?? ['hosting']).map((x) => scopeNames[x] ?? x).join('، ');
      const until = Number.isFinite(c.expiresAt)
        ? new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: 'medium' }).format(new Date(c.expiresAt))
        : undefined;
      row.append(
        Object.assign(document.createElement('code'), {
          textContent: c.code,
          style: 'font-weight:700;letter-spacing:.05em',
        }),
        Object.assign(document.createElement('span'), { textContent: off }),
        Object.assign(document.createElement('span'), {
          textContent: covers,
          style: 'font-size:.8rem;opacity:.7',
        }),
        Object.assign(document.createElement('span'), {
          textContent: `استُخدم ${used}`,
          style: 'font-size:.8rem;opacity:.7',
        }),
      );
      if (until) {
        row.append(
          Object.assign(document.createElement('span'), {
            textContent: `حتّى ${until}`,
            style: 'font-size:.8rem;opacity:.7',
          }),
        );
      }
      const spacer = document.createElement('div');
      spacer.style.flex = '1';
      row.append(spacer);
      // `retireCoupon` writes `active: false`; there is no `retiredAt` field.
      if (c.active === false) {
        row.append(
          Object.assign(document.createElement('span'), {
            textContent: 'موقوف',
            style: 'font-size:.8rem;opacity:.6',
          }),
        );
        row.style.opacity = '.55';
      } else {
        const stop = Object.assign(document.createElement('button'), { textContent: 'أوقفه' });
        stop.onclick = async () => {
          stop.disabled = true;
          await act(() =>
            api(`/api/super/coupons?code=${encodeURIComponent(c.code)}`, { method: 'DELETE' }),
          );
          await draw();
        };
        row.append(stop);
      }
      list.append(row);
    }
  };

  make.onclick = async () => {
    make.disabled = true;
    const num = (input) => (input.value.trim() === '' ? undefined : Number(input.value));
    const created = await act(() =>
      api('/api/super/coupons', {
        method: 'POST',
        body: {
          code: (codeField.value.trim() === '' ? undefined : codeField.value.trim()),
          percentOff: num(percentField),
          amountOff: num(amountField),
          maxRedemptions: num(usesField),
          // The end of the day chosen, not its first instant: `coupons.quote` refuses at `expiresAt`.
          expiresAt: untilField.value.trim() === ''
            ? undefined
            : new Date(`${untilField.value}T23:59:59`).getTime(),
          scopes: scopeBoxes.filter((b) => b.checked).map((b) => b.value),
          note: (noteField.value.trim() === '' ? undefined : noteField.value.trim()),
        },
      }),
    );
    make.disabled = false;
    if (!created) return;
    // The generated code is the whole answer when none was typed, so it is
    // said rather than left to be found in the list below.
    toast(`أُنشئ الكود: ${created.coupon?.code ?? ''}`);
    for (const input of [codeField, percentField, amountField, usesField, untilField, noteField]) {
      input.value = '';
    }
    await draw();
  };

  await draw();
}

registerTab('coupons', 'الكوبونات', render);
