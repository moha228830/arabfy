// A project's mobile app (#116): build it, preview it on a phone, take its code. Loaded the first time the tab is pressed
// (`index.html` imports it on demand), so a visit that never opens it pays nothing for it.
//
// Everything on this page comes from `/api/projects/:id/app`. The page knows nothing of the service behind it: not its
// name, its address, its ids. It draws the state the platform reports, and every word it prints from the platform goes in
// as text, never as markup.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { pollEvery } from './polling.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { el, UI_LOCALE } from './dom.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { openPreview } from './app-preview.js';

const STEPS = [
  ['queued', 'في الطابور'],
  ['running', 'جارٍ البناء'],
  ['succeeded', 'جاهز'],
];
const BUILD_STEP = { requested: 0, queued: 0, running: 1, succeeded: 2 };

const BUILDING_POLL_MS = 3_000;
const PREVIEW_POLL_MS = 10_000;

export function createTargetsTab({ root, api, projectId, formatUnits, download }) {
  let shownFor = null;
  let status = null;
  let note = '';
  let busy = false;
  // The address of the phone's page when the browser would not open its window: shown as a link instead.
  let blockedUrl = '';
  let timer = null;
  let open = false;

  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  const call = async (action, method = 'POST') => {
    const id = projectId();
    return api(`/api/projects/${encodeURIComponent(id)}/app${action ? `/${action}` : ''}`, { method });
  };

  const read = async () => {
    const id = projectId();
    if (!id) return;
    try {
      const next = await call('', 'GET');
      if (id !== projectId()) return;
      status = next;
      if (next.state !== 'previewing') blockedUrl = '';
    } catch (error) {
      note = error.message ?? 'تعذّر قراءة حالة التطبيق';
    }
    paint();
    schedule();
  };

  const schedule = () => {
    stop();
    if (!open || document.hidden || !status) return;
    if (status.state === 'building') timer = pollEvery(read, BUILDING_POLL_MS);
    if (status.state === 'previewing') timer = pollEvery(read, PREVIEW_POLL_MS);
  };

  const act = async (action, working) => {
    if (busy) return;
    busy = true;
    note = '';
    // Said at once, before the platform has answered: the button that was pressed becomes the state it asked for.
    if (working) status = { ...status, state: working };
    paint();
    try {
      const answer = await call(action);
      status = answer;
      if (action === 'build' && answer.unchanged) note = 'لا تغييرات منذ آخر بناء — التطبيق جاهز.';
    } catch (error) {
      note = error.message ?? 'تعذّر تنفيذ الطلب';
      await read();
    } finally {
      busy = false;
      paint();
      schedule();
    }
  };

  /**
   * Opens the phone in a window of its own. The window is opened by the press itself (`openPreview`), before the platform
   * answers, so no browser takes it for a popup; a phone is where that matters most.
   */
  const openPhone = (action) => {
    if (busy) return;
    busy = true;
    note = '';
    blockedUrl = '';
    const opening = openPreview(api, projectId(), action);
    paint();
    opening
      .then((result) => {
        if (action === 'preview') status = { ...result.answer, viewer: undefined };
        if (result.opened) note = 'فُتح الهاتف في نافذة جديدة. ارجع إلى هنا لإيقافه.';
        else {
          blockedUrl = result.url;
          note = 'منع المتصفح فتح النافذة. اضغط الرابط لتفتح الهاتف.';
        }
      })
      .catch(async (error) => {
        note = error.message ?? 'تعذّر فتح المعاينة الآن';
        await read();
      })
      .finally(() => {
        busy = false;
        paint();
        schedule();
      });
  };

  /** The code is the project's own download: the archive carries `mobile/` with the rest. */
  const save = async () => {
    if (busy) return;
    busy = true;
    note = 'نجهّز الملف…';
    paint();
    try {
      await download(projectId());
      note = '';
    } catch (error) {
      note = error.said ?? 'تعذّر تنزيل الكود الآن. حاول بعد قليل.';
    } finally {
      busy = false;
      paint();
      schedule();
    }
  };

  const button = (label, onClick, className = 'bordered') => {
    const node = el('button', className, label);
    node.type = 'button';
    node.disabled = busy;
    node.onclick = onClick;
    return node;
  };

  const steps = (build) => {
    const list = el('ol', 'app-steps');
    const at = BUILD_STEP[build?.state] ?? 0;
    STEPS.forEach(([, label], index) => {
      const item = el('li', index < at ? 'done' : index === at ? 'now' : '', label);
      if (index === 0 && build?.state === 'queued' && build.position) item.textContent = `${label} · رقمك ${build.position.toLocaleString(UI_LOCALE)}`;
      list.append(item);
    });
    return list;
  };

  /** What the phone area says — the idle card says what to press, and never that something is being prepared. */
  const phone = (previewing) => {
    const frame = el('div', 'app-phone');
    frame.append(el('div', 'app-phone-wait', previewing ? 'المعاينة تعمل. افتح الهاتف لتراها.' : 'التطبيق جاهز. اضغط «عاين على هاتف» لتراه.'));
    return frame;
  };

  function paint() {
    root.replaceChildren();
    root.setAttribute('aria-busy', busy ? 'true' : 'false');
    const wrap = el('div', 'app-wrap');
    const head = el('div', 'app-head');
    head.append(el('h3', '', 'تطبيق الجوال'));
    wrap.append(head);

    if (!status) {
      wrap.append(el('p', 'app-muted', 'جارٍ التحميل…'));
    } else {
      const { state, build, prices } = status;
      const price = el('p', 'app-muted', `البناء ${formatUnits(prices.buildUnits)} · المعاينة ${formatUnits(prices.minuteUnits)} للدقيقة. يُخصم من رصيدك، وما فشل من جهتنا يعود إليك.`);

      if (state === 'none') {
        wrap.append(el('p', '', 'حوّل مشروعك إلى تطبيق يعمل على الهاتف، عاينه هنا، ونزّل كوده.'));
        wrap.append(price);
        const row = el('div', 'btn-row');
        row.append(button('ابنِ التطبيق', () => act('build', 'building'), 'primary'));
        wrap.append(row);
      } else if (state === 'building') {
        wrap.append(el('p', '', 'نبني تطبيقك. يستغرق أول بناء بضع دقائق، ويمكنك البقاء هنا أو العودة لاحقًا.'));
        wrap.append(steps(build));
      } else if (state === 'failed') {
        wrap.append(el('p', 'app-error', build?.message ?? 'تعذّر بناء التطبيق.'));
        if (build?.diagnostics?.length) {
          const pre = el('pre', 'app-diagnostics');
          pre.textContent = build.diagnostics.join('\n');
          wrap.append(pre);
        }
        wrap.append(price);
        const row = el('div', 'btn-row');
        row.append(button('أعد البناء', () => act('build', 'building'), 'primary'));
        wrap.append(row);
      } else {
        // ready, or previewing
        wrap.append(phone(state === 'previewing'));
        const row = el('div', 'btn-row');
        if (state === 'previewing') {
          row.append(button('افتح الهاتف', () => { openPhone('viewer'); }, 'primary'));
          row.append(button('أوقف المعاينة', () => act('stop')));
          wrap.append(el('p', 'app-muted', `المعاينة تعمل · ${(status.session?.minutes ?? 1).toLocaleString(UI_LOCALE)} دقيقة محسوبة. تتوقف وحدها بعد عشر دقائق من آخر فتح.`));
          wrap.append(el('p', 'app-muted', 'المعاينة تتصل بموقعك الفعلي: ما تسجّله فيها (حسابًا أو طلبًا) يُسجَّل عندك.'));
        } else {
          row.append(button('عاين على هاتف', () => { openPhone('preview'); }, 'primary'));
          wrap.append(price);
        }
        row.append(button('أعد البناء', () => act('build', 'building')));
        row.append(button('نزّل الكود', save));
        wrap.append(row);
      }
    }
    if (note) {
      const line = el('p', 'app-note', note);
      line.setAttribute('role', 'status');
      wrap.append(line);
    }
    if (blockedUrl) {
      const link = el('a', 'app-open-link', 'افتح الهاتف');
      link.href = blockedUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      wrap.append(link);
    }
    root.append(wrap);
  }

  document.addEventListener('visibilitychange', () => {
    if (!open) return;
    if (document.hidden) stop();
    else void read();
  });

  return {
    /** The tab was pressed, or the project changed under it. */
    async show() {
      open = true;
      const id = projectId();
      if (shownFor !== id) {
        shownFor = id;
        status = null;
        blockedUrl = '';
        note = '';
      }
      paint();
      await read();
    },
    hide() {
      open = false;
      stop();
    },
  };
}
