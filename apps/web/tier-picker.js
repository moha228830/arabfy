/**
 * Model tiers on the page (#191): the composer's «خيارات إضافية» and the tier badge of an open project.
 *
 * Aliases only. The page asks `/api/model-tiers`, which answers what a merchant may know of a tier — its name, a line
 * about it and a cost band — so nothing here can show a model, a provider, a price or a margin. A server that has tiers
 * switched off answers 404, and the tier section simply does not appear.
 */

// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { el } from './dom.js';

/**
 * «تلقائي» first and by default: the site is built in the language the request is written in (the server reads it,
 * `detectSiteLanguage`). A language is sent only when the person picks one, and the pick is for this project only —
 * the next one starts automatic again (the owner's rule, 2026-11-16).
 */
export const LANGUAGES = [
  { id: 'auto', label: 'تلقائي', title: 'يُبنى الموقع بلغة طلبك الأوّل' },
  { id: 'ar', label: 'عربي' },
  { id: 'en', label: 'English' },
];

/** A tier's name or line in the interface's language (#200); Arabic when the server has no English for it. */
function said(text) {
  const english = document.documentElement.lang === 'en' ? text.en : undefined;
  return english === undefined || english === '' ? text.ar : english;
}

const REMEMBERED = { tier: 'nobel.tier' };

/** A per-browser convenience only; private windows and blocked storage simply start from the defaults. */
function recall(key) {
  try { return localStorage.getItem(key) ?? undefined; } catch { return undefined; }
}
function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* the choice still holds for this page */ }
}

/**
 * The tier the composer selects (#253). The server states a default per lane; the page never takes the first card, because a
 * privileged account's list holds its own tiers and the default must never be one of them. An explicit pick wins while it is
 * still offered and is a customer tier; otherwise the lane's default, otherwise the first customer tier.
 */
export function chooseTier({ tiers, defaults, lane, picked }) {
  const customer = tiers.filter((tier) => tier.privileged !== true);
  const offered = (id) => customer.some((tier) => tier.id === id);
  if (picked !== undefined && offered(picked)) return picked;
  for (const id of [defaults?.[lane], defaults?.dsh]) if (id !== undefined && offered(id)) return id;
  return customer[0]?.id;
}

/** Relative cost as four dots, read aloud as words. */
function costBand(band) {
  const dots = el('span', 'tier-cost', '●'.repeat(band) + '○'.repeat(4 - band));
  dots.setAttribute('aria-label', `الكلفة ${band} من 4`);
  return dots;
}

/** A radio group of tier cards; `selected` and `onPick` keep it controlled. */
function tierCards(tiers, selected, onPick) {
  const group = el('div', 'tier-cards');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'مستوى الذكاء');
  for (const tier of tiers) {
    const card = el('button', 'tier-card');
    card.type = 'button';
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', String(tier.id === selected));
    card.dataset.tier = tier.id;
    card.append(el('span', 'tier-alias', said(tier.alias)), el('span', 'tier-line', said(tier.description)), costBand(tier.costBand));
    card.addEventListener('click', () => onPick(tier.id));
    group.append(card);
  }
  return group;
}

/**
 * The collapsed options under the composer: tier and site language. Collapsed, its summary still says what is chosen,
 * so a choice that changes the price is never hidden behind a closed box.
 */
export function createTierOptions({ node, api, lane = () => 'dsh' }) {
  let tiers = [];
  let defaults = {};
  // An explicit pick, this one or an earlier one in this browser; until there is one the tier follows the lane's default.
  let picked = recall(REMEMBERED.tier);
  let tierId;
  let language = 'auto';

  const details = el('details', 'more-options');
  const summary = el('summary', 'more-summary');
  const title = el('span', 'more-title', 'خيارات إضافية');
  const chosen = el('span', 'more-chosen');
  summary.append(title, chosen);
  const body = el('div', 'more-body');
  const tierSection = el('section', 'more-section');
  tierSection.hidden = true;
  const languageSection = el('section', 'more-section');
  body.append(tierSection, languageSection);
  details.append(summary, body);
  node.replaceChildren(details);

  const say = () => {
    const tier = tiers.find((entry) => entry.id === tierId);
    const lang = LANGUAGES.find((entry) => entry.id === language);
    chosen.textContent = [tier && said(tier.alias), lang?.label].filter(Boolean).join(' · ');
  };

  const drawTiers = () => {
    tierSection.replaceChildren(
      el('h3', 'more-heading', 'مستوى الذكاء'),
      tierCards(tiers, tierId, (id) => { picked = id; tierId = id; remember(REMEMBERED.tier, id); drawTiers(); say(); }),
    );
  };

  const drawLanguage = () => {
    const group = el('div', 'seg');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'لغة الموقع');
    const pick = (id) => { language = id; drawLanguage(); say(); };
    group.append(...LANGUAGES.map((option) => {
      const button = el('button', 'seg-option', option.label);
      button.type = 'button';
      if (option.title !== undefined) button.title = option.title;
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', String(option.id === language));
      button.addEventListener('click', () => { pick(option.id); });
      return button;
    }));
    languageSection.replaceChildren(el('h3', 'more-heading', 'لغة الموقع'), group);
  };

  drawLanguage();
  say();

  return {
    async load() {
      try {
        const answer = await api('/api/model-tiers');
        tiers = Array.isArray(answer?.tiers) ? answer.tiers : [];
        defaults = answer?.defaults ?? {};
      } catch {
        tiers = [];
        defaults = {};
      }
      if (tiers.length === 0) { tierSection.hidden = true; tierId = undefined; say(); return; }
      tierId = chooseTier({ tiers, defaults, lane: lane(), picked });
      tierSection.hidden = false;
      drawTiers();
      say();
    },
    /** The merchant switched the lane: a tier they did not pick follows the new lane's default. */
    laneChanged() {
      if (tiers.length === 0) return;
      tierId = chooseTier({ tiers, defaults, lane: lane(), picked });
      drawTiers();
      say();
    },
    /** What the new project starts with; `tierId` is absent when the server offers no tiers, `language` when automatic. */
    choices: () => ({ tierId, language: language === 'auto' ? undefined : language }),
  };
}

/**
 * The tier badge of an open project: what it runs on, and a sheet to move it to another tier. The server refuses a
 * switch while work runs and says so; the badge is also disabled while the page shows a request running.
 */
export function createTierBadge({ node, api, projectId, busy }) {
  let tiers = [];
  let current;
  // A «ابدأ مع سنونو» copy (#210) keeps the tier it was sold with: shown, never offered as a choice.
  let locked = false;
  const button = el('button', 'tier-badge');
  button.type = 'button';
  const sheet = el('dialog', 'tier-sheet');
  sheet.setAttribute('aria-label', 'مستوى الذكاء لهذا المشروع');
  node.replaceChildren(button, sheet);

  const draw = () => {
    const tier = tiers.find((entry) => entry.id === current);
    button.textContent = tier ? `المستوى: ${said(tier.alias)}` : 'المستوى';
    button.hidden = tiers.length === 0;
    button.disabled = locked || busy();
    button.title = locked ? 'مستوى هذا المشروع ثابت' : button.disabled ? 'أوقف الطلب الجاري أولًا ثم بدّل المستوى' : 'بدّل مستوى الذكاء لهذا المشروع';
  };

  const open = () => {
    const notice = el('p', 'tier-error');
    notice.hidden = true;
    const close = el('button', 'bordered', 'إغلاق');
    close.type = 'button';
    close.addEventListener('click', () => sheet.close());
    const pick = async (id) => {
      if (id === current) { sheet.close(); return; }
      try {
        const answer = await api(`/api/projects/${encodeURIComponent(projectId())}/tier`, { method: 'PUT', body: { tierId: id } });
        current = answer.tierId;
        sheet.close();
        draw();
      } catch (error) {
        notice.textContent = error instanceof Error && error.message ? error.message : 'تعذّر تبديل المستوى الآن.';
        notice.setAttribute('role', 'alert');
        notice.hidden = false;
      }
    };
    sheet.replaceChildren(
      el('h3', 'more-heading', 'مستوى الذكاء'),
      el('p', 'note', 'أول رسالة بعد التبديل أغلى قليلًا، لأن ذاكرة المحادثة المؤقتة تبدأ من جديد.'),
      tierCards(tiers, current, (id) => { void pick(id); }),
      notice,
      close,
    );
    sheet.showModal();
  };
  button.addEventListener('click', () => { if (!locked && !busy()) open(); });

  return {
    async show(tierId, isLocked = false) {
      current = tierId;
      locked = isLocked;
      try {
        const answer = await api('/api/model-tiers');
        tiers = Array.isArray(answer?.tiers) ? answer.tiers : [];
      } catch {
        tiers = [];
      }
      draw();
    },
    /** Re-reads `busy()` — called when the page's request state changes. */
    refresh: draw,
  };
}
