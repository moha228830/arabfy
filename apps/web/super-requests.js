// Moved from the customer's page into the operator's portal (#221): the same screen and sentences, on `/api/super/*`.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, file, toast, registerTab } from './super-kit.js';
// oxlint-disable-next-line import/extensions
import { UI_LOCALE } from './dom.js';

const SERVICE_KIND_LABEL = { build: 'اطلب موقعك (24–48 ساعة)', quote: 'عرض سعر', support: 'الدعم الفني', 'publish-app': 'رفع التطبيق على المتجرين', 'private-server': 'رفع الموقع على سيرفر خاص', consultation: 'حجز استشارة أو مراجعة مشروع' };
const SERVICE_STATUS_LABEL = { pending: 'جاري الرد', replied: 'تم الرد', closed: 'مغلق' };

/** The operator's inbox of service requests (#183): who asked, on what number, what for, and where it stands. */
async function render(sheet) {
  const head = Object.assign(document.createElement('h2'), { textContent: 'طلبات الخدمة' });
  const note = Object.assign(document.createElement('p'), { className: 'note', textContent: 'الأحدث أولًا. ما بقي «جاري الرد» لم يُردّ عليه بعد.' });
  const list = document.createElement('div');
  list.style.cssText = 'display:grid;gap:.6rem;margin-block-start:.8rem;max-height:60vh;overflow:auto';
  sheet.append(head, note, list);
  let rows = [];
  try {
    rows = (await api('/api/super/service-requests')).requests ?? [];
  } catch (error) {
    list.append(Object.assign(document.createElement('p'), { textContent: error.message ?? 'تعذّر تحميل الطلبات' }));
    return;
  }
  const pending = rows.filter((row) => row.status === 'pending').length;
  head.textContent = pending > 0 ? `طلبات الخدمة (${pending} جاري الرد)` : 'طلبات الخدمة';
  if (rows.length === 0) list.append(Object.assign(document.createElement('p'), { className: 'note', textContent: 'لا طلبات بعد.' }));
  for (const row of rows) {
    const card = document.createElement('article');
    card.style.cssText = 'display:grid;gap:.35rem;padding:.7rem .85rem;border:1px solid var(--line);border-radius:.7rem';
    const top = document.createElement('div');
    top.style.cssText = 'display:flex;gap:.6rem;align-items:center;flex-wrap:wrap';
    // The kind is turned into words first, and an unknown one is said as a request: the identifier is never shown (#193).
    const label = SERVICE_KIND_LABEL[row.kind] ?? 'طلب خدمة';
    const kind = Object.assign(document.createElement('strong'), { textContent: label });
    const at = Object.assign(document.createElement('span'), { className: 'note', textContent: new Date(row.createdAt).toLocaleString(UI_LOCALE) });
    top.append(kind, at);
    const digits = String(row.phone).replaceAll(/\D/g, '');
    const contact = document.createElement('div');
    contact.style.cssText = 'display:flex;gap:.8rem;flex-wrap:wrap;direction:ltr;justify-content:flex-end';
    const call = Object.assign(document.createElement('a'), { href: `tel:${row.phone}`, textContent: row.phone });
    const wa = Object.assign(document.createElement('a'), { href: `https://wa.me/${digits}`, target: '_blank', rel: 'noopener noreferrer', textContent: 'واتساب' });
    contact.append(call, wa);
    const who = Object.assign(document.createElement('span'), { className: 'note', textContent: [row.name, row.ownerId === undefined ? 'زائر' : 'عميل مسجّل'].filter(Boolean).join(' · ') });
    const need = Object.assign(document.createElement('p'), { textContent: row.need });
    need.style.cssText = 'margin:0;white-space:pre-wrap;overflow-wrap:anywhere';
    const state = document.createElement('select');
    for (const [value, label] of Object.entries(SERVICE_STATUS_LABEL)) state.append(Object.assign(document.createElement('option'), { value, textContent: label, selected: value === row.status }));
    const save = Object.assign(document.createElement('button'), { type: 'button', className: 'bordered', textContent: 'حفظ الحالة' });
    save.onclick = async () => {
      save.disabled = true;
      try {
        await api(`/api/super/service-requests/${row.id}/status`, { method: 'POST', body: { status: state.value } });
        row.status = state.value;
        toast('حُفظت الحالة');
      } catch (error) { toast(error.message ?? 'تعذّر الحفظ'); }
      finally { save.disabled = false; }
    };
    const foot = document.createElement('div');
    foot.style.cssText = 'display:flex;gap:.5rem;align-items:center';
    foot.append(state, save);
    // A «اطلب موقعك» request's logo and voice note (#253), read with the session.
    const media = document.createElement('div');
    media.style.cssText = 'display:flex;gap:.8rem;align-items:center;flex-wrap:wrap';
    if (row.logo !== undefined) {
      const logo = Object.assign(document.createElement('img'), { alt: 'الشعار' });
      logo.style.cssText = 'max-width:96px;max-height:96px;object-fit:contain;border:1px solid var(--line);border-radius:.5rem';
      file(`/api/super/service-requests/files/${row.logo.id}`).then((url) => { logo.src = url; }, () => { logo.alt = 'تعذّر تحميل الشعار'; });
      media.append(logo);
    }
    if (row.voice !== undefined) {
      const voice = Object.assign(document.createElement('audio'), { controls: true });
      file(`/api/super/service-requests/files/${row.voice.id}`).then((url) => { voice.src = url; }, () => { voice.replaceWith(Object.assign(document.createElement('span'), { className: 'note', textContent: 'تعذّر تحميل الرسالة الصوتية' })); });
      media.append(voice);
    }
    card.append(top, contact, who, need, ...(media.childElementCount === 0 ? [] : [media]), foot);
    list.append(card);
  }
}

registerTab('requests', 'طلبات الخدمة', render);
