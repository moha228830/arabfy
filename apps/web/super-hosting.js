// Moved from the customer's page into the operator's portal (#221): the same screen and sentences, on `/api/super/*`.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, act, toast, field, select } from './super-kit.js';
// oxlint-disable-next-line import/extensions
import { UI_LOCALE } from './dom.js';

/** The operator's reading of a shop's standing, from the platform's own record — the state, the reason and the date it lands on. */
function standingSaid(standing) {
  if (standing === undefined) return undefined;
  const on = (at) => new Date(at).toLocaleDateString(UI_LOCALE, { dateStyle: 'medium' });
  const reason = standing.suspension?.reason ?? '';
  if (standing.state === 'suspending') return { long: `سيتوقّف الموقع في ${on(standing.suspension.effectiveAt)} — ${reason}. يعمل حتّى ذلك التاريخ.`, tone: 'var(--warn,#c90)' };
  if (standing.state === 'suspended') return { long: `الموقع متوقّف — ${reason}.${standing.removesAt === undefined ? '' : ` تُزال نسخته في ${on(standing.removesAt)}.`}`, tone: 'var(--danger)' };
  if (standing.state === 'terminated') return { long: `أُزيل الموقع — ${reason}. بياناته محفوظةٌ حتّى ${on(standing.keptUntil)}.`, tone: 'var(--danger)' };
  return undefined;
}

/** One shop's plan, and stopping it or putting it back. */
export async function renderHosting(sheet, noticeMs) {
  sheet.append(
    Object.assign(document.createElement('h2'), { textContent: 'استضافة مشروع' }),
    Object.assign(document.createElement('p'), {
      textContent:
        'أدوات المشرف على مشروعٍ بعينه: باقته، وإيقاف موقعه أو إعادته. ' +
        'الإيقاف لا يحذف شيئًا — الحاوية وبيانات المتجر تبقى، والعودة فوريّة.',
    }),
  );


  const idField = field('معرّف المشروع');
  const idBox = document.createElement('div');
  idBox.style.cssText = 'display:grid;gap:.5rem;margin-block-end:.9rem';
  idBox.append(idField);
  sheet.append(idBox);

  /**
   * Where the platform's own answer is drawn, and the only source on this
   * screen for what is true of the shop.
   *
   * Redrawn after every action from the record that action returned — never
   * from what this page assumed would happen. A dialog that reported success
   * from its own optimism is how an operator comes to believe a shop is down
   * when it is not.
   */
  const standingBox = document.createElement('div');
  standingBox.style.cssText = 'margin-block-end:.9rem';
  sheet.append(standingBox);

  const draw = (project) => {
    standingBox.replaceChildren();
    if (project === undefined) return;
    const said = standingSaid(project.standing);
    standingBox.append(
      Object.assign(document.createElement('div'), {
        // The plan id as the record carries it. No label is written here:
        // «ابدأ» and «أساسيّة» live in `plans.ts`, and a second spelling of
        // one of them on an operator's screen is the drift that file opens
        // by refusing.
        textContent: `${project.name} · ${project.hosting?.planId ?? 'بلا باقةٍ مسجَّلة'}`,
        style: 'font-weight:700',
      }),
      Object.assign(document.createElement('div'), {
        // The merchant's own sentence, shown to the operator unchanged. Two
        // renderings of one standing is how a screen comes to promise a
        // merchant something the platform is not doing.
        textContent: said?.long ?? 'الاستضافة تعمل، ولا شيء معلَّق.',
        style: `font-size:.85rem;line-height:1.9;${said === undefined ? 'opacity:.75' : `color:${said.tone}`}`,
      }),
    );
  };

  /**
   * One call, one redraw, and the id read at the moment of the press.
   *
   * Read here rather than captured when the dialog opened, because the
   * operator types it after that — and a captured empty string would send
   * every action to `/api/projects//…`.
   */
  const send = async (button, path, body) => {
    const projectId = idField.value.trim();
    if (projectId === '') {
      toast('أدخل معرّف المشروع');
      return;
    }
    button.disabled = true;
    const answer = await act(() =>
      api(`/api/super/projects/${encodeURIComponent(projectId)}/${path}`, { method: 'POST', body }),
    );
    button.disabled = false;
    if (!answer) return;
    draw(answer.project);
  };

  // ── Stopping it, and putting it back ────────────────────────────────────
  const stopBox = document.createElement('div');
  stopBox.style.cssText =
    'display:grid;gap:.5rem;border:1px solid var(--line);border-radius:.5rem;padding:.6rem .7rem;margin-block-end:.7rem';
  const reasonField = field('سبب الإيقاف — يقرؤه التاجر على شاشته');
  /**
   * The date, before the press and not after it.
   *
   * `noticeMs` is the floor the server applies, sent by
   * `/api/super/me`; this only renders it. The second sentence is the truth about
   * a shop that already carries a notice: `suspendHosting` keeps the standing
   * date on purpose, so no path lengthens a notice and none shortens one —
   * and an operator correcting a typo must not read this line as a promise
   * that the clock restarts.
   */
  const when = Object.assign(document.createElement('div'), {
    textContent:
      noticeMs === undefined
        ? ''
        : `يسري في ${new Date(Date.now() + noticeMs).toLocaleDateString(UI_LOCALE, { dateStyle: 'medium' })}` +
          ' — والموقع يعمل حتّى ذلك التاريخ. وإن كان عليه إيقافٌ قائمٌ فتاريخه لا يتغيّر.',
    style: 'font-size:.8rem;opacity:.75;line-height:1.8',
  });
  const stop = Object.assign(document.createElement('button'), {
    className: 'danger',
    textContent: 'أوقف الموقع',
  });
  stop.onclick = () => {
    const reason = reasonField.value.trim();
    // Refused here as well as in the gateway, and not as a duplicate rule: the
    // gateway's refusal is the enforcement, and this is the difference between
    // an operator being told before they press and a 400 after it.
    if (reason === '') {
      toast('اكتب سببًا — التاجر هو من يقرؤه');
      return undefined;
    }
    return send(stop, 'suspend', { reason });
  };
  // One press, as it is one decision being undone.
  const resume = Object.assign(document.createElement('button'), { textContent: 'أعِد الموقع' });
  resume.onclick = () => send(resume, 'resume', {});
  stopBox.append(reasonField, when, stop, resume);
  sheet.append(stopBox);

  // ── The plan it is on ───────────────────────────────────────────────────
  /**
   * `setHosting`'s door, and it belongs on this sheet rather than a fourth.
   *
   * It is the same gate over the same project, and it is the instrument for
   * the one refusal `resumeHosting` makes: a shop the unpaid ladder stopped
   * does not come back by being resumed — the term is still over — it comes
   * back by being given a term. An operator sent here by that refusal must
   * find the fix on the screen that refused them.
   *
   * The plan is named by its id, as `plans.ts` spells it.
   */
  const planBox = document.createElement('div');
  planBox.style.cssText =
    'display:grid;gap:.5rem;border:1px solid var(--line);border-radius:.5rem;padding:.6rem .7rem';
  // The portal has no plan list of its own (`/api/plans` is the customer's route): the operator types the plan's id.
  const planField = field('معرّف الباقة (كما في الباقات)');
  const termField = select([
    ['year', 'سنة'],
    ['half-year', 'نصف سنة'],
    ['month', 'شهر'],
    ['free', 'مجّانيّة'],
  ]);
  const grant = Object.assign(document.createElement('button'), {
    className: 'primary',
    textContent: 'طبّق الباقة',
  });
  grant.onclick = () =>
    send(grant, 'hosting', { planId: planField.value.trim(), term: termField.value });
  planBox.append(
    Object.assign(document.createElement('div'), {
      textContent: 'الباقة — يُحمَل ما تبقّى من المدّة، ولا يؤخذ شيءٌ ممّن دفع.',
      style: 'font-size:.8rem;opacity:.75',
    }),
    planField,
    termField,
    grant,
  );
  sheet.append(planBox);
}

/** Which shops are outgrowing the plan they pay for. */
export async function renderTransfer(sheet) {
  sheet.append(
    Object.assign(document.createElement('h2'), { textContent: 'استهلاك النقل' }),
    Object.assign(document.createElement('p'), {
      textContent: 'ما نقله كلُّ موقعٍ منشورٍ هذا الشهر، مقابل ما تشمله باقته.',
    }),
  );
  const list = document.createElement('div');
  list.style.cssText = 'display:grid;gap:.5rem';
  sheet.append(list);
  list.append(Object.assign(document.createElement('div'), { textContent: 'يُقرأ…' }));

  const answer = await api('/api/super/hosting/transfer').catch((error) => ({ error: error.message }));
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
  const rows = answer.projects ?? [];
  if (rows.length === 0) {
    // Worth saying, rather than an empty box that reads like a screen which
    // failed to load.
    list.append(
      Object.assign(document.createElement('div'), {
        textContent: 'لا استهلاك مسجَّلٌ هذا الشهر.',
        style: 'opacity:.7',
      }),
    );
    return;
  }
  for (const row of rows) {
    const t = row.transfer;
    const card = document.createElement('div');
    card.style.cssText =
      'border:1px solid var(--line);border-radius:.5rem;padding:.6rem .7rem;display:grid;gap:.3rem';
    card.append(
      Object.assign(document.createElement('div'), {
        textContent: `${row.name} · ${row.planId}`,
        style: 'font-weight:700',
      }),
      Object.assign(document.createElement('div'), {
        textContent:
          `${t.usedGb.toLocaleString(UI_LOCALE, { maximumFractionDigits: 1 })} من ` +
          `${t.allowanceGb.toLocaleString(UI_LOCALE)} ج.ب · ` +
          `${Math.round(t.fraction * 100).toLocaleString(UI_LOCALE)}٪`,
        style: `font-size:.85rem;${t.over ? 'color:var(--danger)' : 'opacity:.75'}`,
      }),
    );
    list.append(card);
  }
}
