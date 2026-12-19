// The six stop switches (#221): each with what it closes and what it leaves serving.
// Moved from the customer's page into the operator's portal. Throwing one asks for a confirmation that says exactly that;
// releasing one does not ask, because reopening is never the dangerous direction. Every throw is an audited act.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, toast, registerTab } from './super-kit.js';
// oxlint-disable-next-line import/extensions
import { UI_LOCALE } from './dom.js';

async function render(sheet) {
  let view = await api('/api/super/emergency');
  let busy = '';
  const paint = () => {
    const on = view.switches.filter((item) => view.state[item.name]);
    const banner = document.createElement('p');
    banner.className = 'emergency-banner';
    banner.hidden = on.length === 0;
    banner.textContent = `⛔ وضع الطوارئ مفعّل: ${on.map((item) => item.title).join('، ')}`;
    sheet.replaceChildren(
      Object.assign(document.createElement('h2'), { textContent: 'الطوارئ' }),
      Object.assign(document.createElement('p'), {
        className: 'note',
        textContent: 'كلّ مفتاحٍ يعمل فورًا بلا إعادة تشغيل، ويُسجَّل في سجلّ التدقيق، ويُلغى بضغطة. المتاجر المنشورة لا تتوقّف بأيٍّ منها.',
      }),
      banner,
    );
    sheet.append(...view.switches.map((item) => {
      const flag = view.state[item.name];
      const row = document.createElement('div');
      row.className = 'emergency-switch';
      const title = Object.assign(document.createElement('b'), { textContent: item.title });
      if (flag) title.append(Object.assign(document.createElement('span'), { className: 'on', textContent: ' — مفعّل' }));
      const unavailable = item.name === 'shield' && view.shieldWired !== true;
      const button = Object.assign(document.createElement('button'), {
        type: 'button',
        className: flag ? 'primary' : 'bordered',
        textContent: busy === item.name ? '…' : flag ? 'إلغاء' : 'تفعيل',
        disabled: busy !== '' || unavailable,
      });
      button.onclick = async () => {
        const next = !flag;
        if (next && !confirm(`${item.title}\n\n${item.detail}\n\nتفعيل الآن؟`)) return;
        busy = item.name;
        paint();
        try {
          const answer = await api('/api/super/emergency', { method: 'POST', body: { switch: item.name, on: next } });
          view = { ...view, state: answer.state };
          toast(next ? `فُعّل: ${item.title}` : `أُلغي: ${item.title}`);
        } catch (error) {
          toast(error.message);
        } finally {
          busy = '';
          paint();
        }
      };
      const since = flag
        ? ` · منذ ${new Intl.DateTimeFormat(UI_LOCALE, { timeStyle: 'short', dateStyle: 'short' }).format(new Date(flag.since))} — ${flag.by}`
        : '';
      row.append(
        title,
        button,
        Object.assign(document.createElement('small'), {
          textContent: unavailable ? 'واجهة الحافّة غير مضبوطة على هذا النشر بعد.' : `${item.detail}${since}`,
        }),
      );
      return row;
    }));
  };
  paint();
}

registerTab('emergency', 'الطوارئ', render);
