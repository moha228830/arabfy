/**
 * The owner's model tier catalog (#191): every tier with what it costs and what it sells at, an editor for one tier
 * against the revision read, and the history of who changed what. Super routes only; the server checks the super session, the
 * second factor and the margin floor, and refuses an edit made over someone else's. Moved into the operator's portal (#221),
 * with the way to put a project on a privileged tier the customer's own picker never offers.
 */

// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { el, UI_LOCALE } from './dom.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, toast, field, select, button, said, registerTab } from './super-kit.js';

const PPM = 1_000_000;

/** What a tier sells at, in words an owner reads: price over the provider's list price, and the margin left after the provider's fee. */
export function sellingLine(tier) {
  const markup = 10_000 / (10_000 - tier.marginBp);
  const factor = tier.costFactorPpm / PPM;
  const overList = markup * factor;
  return `السعر ≈ ${overList.toFixed(2)}× سعر المزود · هامش ${(tier.marginBp / 100).toFixed(1)}% بعد رسوم المزود (${((factor - 1) * 100).toFixed(1)}%)`;
}

/** A new tier's starting document: a disabled customer tier the owner completes and enables. */
export function blankTier() {
  return {
    id: 'new-tier', alias: { ar: 'مستوى جديد', en: 'New tier' }, description: { ar: 'وصف قصير', en: 'Short description' },
    costBand: 2, audience: 'customer', enabled: false, order: 9, provider: 'openrouter', upstreamModel: 'vendor/model-1.0', providerOrder: ['Vendor'],
    prices: { inputPerMillion: 1, outputPerMillion: 1, cacheReadPerMillion: 0.1, cacheWritePerMillion: 1 },
    costFactorPpm: 1_055_000, marginBp: 5000, contextWindow: 200_000, maxOutput: 32_000, vision: false, cacheMarkers: false,
  };
}

/** The operator's own move of one project onto one tier, the privileged tiers included. */
function assignPanel(tiers) {
  const box = el('section', 'super-panel');
  const project = field('معرّف المشروع');
  project.dir = 'ltr';
  const choice = select(tiers.filter((entry) => entry.tier.enabled).map((entry) => [entry.tier.id, `${entry.tier.alias.ar} · ${entry.tier.id}${entry.tier.audience === 'customer' ? '' : ' (مميّز)'}`]), 'المستوى');
  const go = el('button', 'primary', 'ضع المشروع على هذا المستوى');
  go.type = 'button';
  go.addEventListener('click', async () => {
    const projectId = project.value.trim();
    if (projectId === '') { toast('أدخل معرّف المشروع'); return; }
    go.disabled = true;
    try {
      const answer = await api(`/api/super/projects/${encodeURIComponent(projectId)}/tier`, { method: 'PUT', body: { tierId: choice.value } });
      toast(`المشروع الآن على المستوى ${answer.tierId}`);
    } catch (error) { toast(error.message ?? 'تعذّر نقل المشروع'); } finally { go.disabled = false; }
  });
  box.append(el('h3', '', 'مستوى مشروع بعينه'), el('p', 'note', 'يُقبل المستوى المميّز هنا وحدك؛ ويُرفض ما دام الوكيل يعمل على المشروع، وما بدأ من «ابدأ مع سنونو» يبقى على مستواه.'), project, choice, go);
  return box;
}

/**
 * «الحسابات المميّزة»: the accounts the operator has flagged, and the way to flag or unflag one found by its address.
 * Nothing but the operator's own list and the address typed here is drawn, always as text.
 */
function privilegedPanel() {
  const box = el('section', 'super-panel');
  const list = el('ul', 'admin-tier-history');
  const found = el('div', 'admin-tier-row');
  const email = field('بريد الحساب');
  email.dir = 'ltr';
  const search = button('ابحث');
  const set = async (account, privileged) => {
    await api(`/api/super/accounts/${encodeURIComponent(account.userId)}/privileged`, { method: 'PUT', body: { privileged } });
    toast(privileged ? 'صار الحساب مميّزًا' : 'أُزيل الوسم عن الحساب');
    await refresh();
  };
  const refresh = async () => {
    const { accounts } = await api('/api/super/privileged');
    list.replaceChildren(...(accounts.length === 0 ? [said('لا حسابات مميّزة.')] : accounts.map((account) => {
      const row = el('li', 'note', account.email);
      const off = button('إزالة الوسم');
      off.addEventListener('click', () => { set(account, false).catch((error) => { toast(error.message ?? 'تعذّر الحفظ'); }); });
      row.append(' ', off);
      return row;
    })));
  };
  search.addEventListener('click', async () => {
    found.replaceChildren();
    try {
      const { account } = await api(`/api/super/accounts?email=${encodeURIComponent(email.value.trim())}`);
      const on = button('اجعل الحساب مميّزًا', 'primary');
      on.addEventListener('click', () => { set(account, true).catch((error) => { toast(error.message ?? 'تعذّر الحفظ'); }); });
      found.append(el('span', 'note', account.email), on);
    } catch (error) { found.append(said(error.message ?? 'تعذّر البحث', 'bad')); }
  });
  email.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); search.click(); } });
  box.append(
    el('h3', '', 'الحسابات المميّزة'),
    el('p', 'note', 'تفتح لهذه الحسابات الشرائح المميّزة والقدرات قيد الإثبات وأدوات الهاتف. الوسم يضعه السوبر وحده، ولا يُوسَم حساب سوبر.'),
    email, search, found, list,
  );
  refresh().catch((error) => { list.replaceChildren(said(error.message ?? 'تعذّر تحميل القائمة', 'bad')); });
  return box;
}

export function createAdminTiers(host) {
  const editor = (entry, refresh) => {
    const box = el('section', 'admin-tier-editor');
    const area = el('textarea', 'admin-tier-json');
    area.rows = 18;
    area.spellcheck = false;
    area.dir = 'ltr';
    area.value = JSON.stringify(entry?.tier ?? blankTier(), null, 2);
    const notice = el('p', 'tier-error');
    notice.hidden = true;
    const save = el('button', 'primary', 'حفظ');
    save.type = 'button';
    save.addEventListener('click', async () => {
      let tier;
      try { tier = JSON.parse(area.value); } catch { notice.textContent = 'النص ليس JSON صالحًا.'; notice.setAttribute('role', 'alert'); notice.hidden = false; return; }
      try {
        await api(`/api/super/model-tiers/${encodeURIComponent(String(tier.id ?? ''))}`, { method: 'PUT', body: { tier, expectedRevision: entry?.revision ?? null } });
        await refresh();
      } catch (error) {
        notice.textContent = error instanceof Error && error.message ? error.message : 'تعذّر الحفظ.';
        notice.setAttribute('role', 'alert');
        notice.hidden = false;
      }
    });
    box.append(el('h3', 'more-heading', entry ? `تعديل ${entry.tier.id} (مراجعة ${entry.revision})` : 'مستوى جديد'), area, notice, save);
    return box;
  };

  const render = async () => {
    const [{ tiers, minMarginBp }, { history }] = await Promise.all([api('/api/super/model-tiers'), api('/api/super/model-tiers/history')]);
    const list = el('div', 'admin-tier-list');
    const workspace = el('div', 'admin-tier-workspace');
    for (const entry of tiers) {
      const { tier } = entry;
      const row = el('div', 'admin-tier-row');
      row.append(
        el('strong', '', `${tier.alias.ar} · ${tier.id}`),
        el('span', 'note', `${tier.audience === 'customer' ? 'للعملاء' : 'للمميّزين'} · ${tier.enabled ? 'مفعّل' : 'معطّل'} · ${tier.provider} · ${tier.upstreamModel}`),
        el('span', 'note', sellingLine(tier)),
      );
      const edit = el('button', 'bordered', 'تعديل');
      edit.type = 'button';
      edit.addEventListener('click', () => workspace.replaceChildren(editor(entry, render)));
      row.append(edit);
      list.append(row);
    }
    const add = el('button', 'bordered', 'مستوى جديد');
    add.type = 'button';
    add.addEventListener('click', () => workspace.replaceChildren(editor(undefined, render)));
    const log = el('ol', 'admin-tier-history');
    for (const change of history.slice(0, 30)) {
      const before = change.before === undefined ? 'إنشاء' : `هامش ${change.before.marginBp / 100}%`;
      log.append(el('li', 'note', `${new Date(change.at).toLocaleString(UI_LOCALE)} · ${change.actor} · ${change.tierId} r${change.revision} · ${before} ← هامش ${change.after.marginBp / 100}%`));
    }
    host.replaceChildren(
      el('h2', '', 'مستويات النماذج'),
      el('p', 'note', `أدنى هامش يقبله الخادم: ${minMarginBp / 100}%. لا يرى العميل إلا الاسم المستعار والوصف وشريحة الكلفة.`),
      list, add, workspace,
      assignPanel(tiers),
      privilegedPanel(),
      el('h3', 'more-heading', 'سجل التعديلات'), log,
    );
  };

  return { render };
}

registerTab('tiers', 'الشرائح', (container) => createAdminTiers(container).render());
