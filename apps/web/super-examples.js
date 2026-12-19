// Examples (#87, #221): the operator freezes a built project as the next version of an example, and changes the price,
// visibility, order and wording of a live one. Using an example stays the customer's route; this is only adopt and update.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, act, toast, field, select, head, button, panel, registerTab } from './super-kit.js';

const CATEGORIES = [['site', 'مواقع'], ['store', 'متاجر'], ['booking', 'أنظمة حجوزات']];
/** What an example costs is stored in thousandths of a dollar. */
const units = (dollars) => Math.round(Number(dollars) * 1000);


function adoptForm() {
  const project = field('معرّف المشروع المبنيّ');
  const id = field('معرّف المثال (حروف صغيرة وأرقام وشرطات)');
  const category = select(CATEGORIES, 'الفئة');
  const sub = field('القسم الفرعي (اختياري، حروف صغيرة)');
  const title = field('العنوان');
  const summary = field('الوصف');
  const price = field('السعر بالدولار', 'number');
  const live = field('رابط المعاينة https (اختياري)');
  const order = field('الترتيب (افتراضي ١٠٠)', 'number');
  for (const input of [project, id, sub, live]) input.dir = 'ltr';
  const go = button('اعتمد المشروع مثالًا', 'primary');
  go.onclick = async () => {
    const example = {
      id: id.value.trim(), category: category.value, title: title.value.trim(), summary: summary.value.trim(), priceUnits: units(price.value === '' ? 0 : price.value),
      ...(sub.value.trim() === '' ? {} : { subcategory: sub.value.trim() }),
      ...(live.value.trim() === '' ? {} : { liveUrl: live.value.trim() }),
      ...(order.value.trim() === '' ? {} : { order: Number(order.value) }),
    };
    go.disabled = true;
    const done = await act(() => api('/api/super/examples', { method: 'POST', body: { projectId: project.value.trim(), example } }));
    go.disabled = false;
    if (done) toast(`اعتُمد «${done.example?.id ?? example.id}» — النسخة ${String(done.example?.version ?? '')}`);
  };
  const box = panel(
    Object.assign(document.createElement('h3'), { textContent: 'اعتماد مشروعٍ مثالًا' }),
    Object.assign(document.createElement('p'), { className: 'note', textContent: 'يجمّد مصدر المشروع كنسخةٍ جديدة من المثال. المثال الجديد يبقى مخفيًّا حتّى تفعّله من الأسفل.' }),
    project, id, category, sub, title, summary, price, live, order, go,
  );
  return box;
}

function updateForm() {
  const id = field('معرّف المثال');
  id.dir = 'ltr';
  const price = field('السعر بالدولار (اتركه فارغًا لعدم التغيير)', 'number');
  const order = field('الترتيب', 'number');
  const title = field('العنوان');
  const summary = field('الوصف');
  const live = field('رابط المعاينة https');
  live.dir = 'ltr';
  const visible = select([['', 'الظهور: بلا تغيير'], ['true', 'أظهره للعملاء'], ['false', 'أخفِه']], 'الظهور');
  const go = button('احفظ التعديل', 'primary');
  go.onclick = async () => {
    const patch = {};
    if (price.value.trim() !== '') patch.priceUnits = units(price.value);
    if (order.value.trim() !== '') patch.order = Number(order.value);
    if (title.value.trim() !== '') patch.title = title.value.trim();
    if (summary.value.trim() !== '') patch.summary = summary.value.trim();
    if (live.value.trim() !== '') patch.liveUrl = live.value.trim();
    if (visible.value !== '') patch.enabled = visible.value === 'true';
    if (id.value.trim() === '' || Object.keys(patch).length === 0) { toast('اكتب المعرّف وحقلًا واحدًا على الأقل.'); return; }
    go.disabled = true;
    const done = await act(() => api(`/api/super/examples/${encodeURIComponent(id.value.trim())}`, { method: 'PUT', body: patch }));
    go.disabled = false;
    if (done) toast(`حُفظ «${done.example?.id ?? id.value.trim()}»`);
  };
  return panel(
    Object.assign(document.createElement('h3'), { textContent: 'تعديل مثالٍ قائم' }),
    Object.assign(document.createElement('p'), { className: 'note', textContent: 'السعر والظهور والترتيب والنصّ، دون المساس بالمصدر.' }),
    id, price, order, title, summary, live, visible, go,
  );
}

async function render(sheet) {
  sheet.replaceChildren(head('الأمثلة'), adoptForm(), updateForm());
}

registerTab('examples', 'الأمثلة', render);
