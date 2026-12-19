// Opening a project's running app preview on a phone (#122).
//
// The page that draws the phone cannot live inside ours: it needs a cookie it never gets in a frame from another site, and
// answers «sign in through the link the owner shared». So it opens as a page of its own, from the press that asked for it.
// The tab and the button under the chat both open it this way, and this is the one place that does.

const WAIT_PAGE =
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>تطبيقك</title>' +
  '<body dir="rtl" style="margin:0;display:grid;place-items:center;min-height:100vh;font-family:system-ui,sans-serif;color:#33413c;background:#f5f6f2">' +
  '<p id="said" style="font-size:1.05rem;line-height:1.8;padding:0 1.5rem;text-align:center;white-space:pre-line">جارٍ تشغيل التطبيق على الهاتف… نحو عشر ثوانٍ</p></body>';

/** The service being busy is a moment, not an answer: asking again returns the preview it already started. */
const TRANSIENT = new Set([429, 502, 503, 504]);
const RETRY_AFTER_MS = 3_000;

const say = (win, text) => {
  try {
    const line = win && !win.closed ? win.document.querySelector('#said') : null;
    if (line) line.textContent = text;
  } catch {
    // A window we may not write to is still a window.
  }
};

/**
 * Opens the window first, inside the press, and only then asks the platform: a window opened after an await is a popup the
 * browser blocks, on a phone more than anywhere. If it is blocked anyway the caller gets the address, to show as a link.
 *
 * `action` is `preview` (start one, or take the one that is running) or `viewer` (a fresh link to the one that is running).
 * Resolves `{ answer, url, opened }`; rejects with the platform's own words. A failure is written into the window and the
 * window is left open: a window that flashes and closes sends the customer back to the same page with no word of why.
 * A busy service is asked once more, since starting a preview is safe to repeat.
 */
export async function openPreview(api, projectId, action) {
  const win = window.open('', '_blank');
  if (win) {
    try {
      win.opener = null;
      win.document.write(WAIT_PAGE);
      win.document.close();
    } catch {
      // A window we may not write to is still a window.
    }
  }
  const path = `/api/projects/${encodeURIComponent(projectId)}/app/${action}`;
  try {
    let answer;
    for (let attempt = 1; answer === undefined; attempt += 1) {
      try {
        answer = await api(path, { method: 'POST' });
      } catch (error) {
        if (attempt > 1 || !TRANSIENT.has(error.status)) throw error;
        say(win, 'الخدمة مشغولة لحظة… نحاول مرة أخرى');
        await new Promise((resolve) => {
          setTimeout(resolve, RETRY_AFTER_MS);
        });
      }
    }
    const viewer = action === 'preview' ? answer.viewer : answer;
    const raw = viewer?.url ?? '';
    // Ours (`/m/<code>`) or the page's own: nothing else is ever opened.
    if (!raw.startsWith('https://') && !raw.startsWith('/m/')) throw new Error('لا رابط للمعاينة الآن. حاول بعد لحظات.');
    const url = new URL(raw, window.location.origin).href;
    const opened = Boolean(win) && !win.closed;
    if (opened) win.location.href = url;
    return { answer, url, opened };
  } catch (error) {
    say(win, `تعذّر تشغيل المعاينة:\n${error.message ?? 'خطأ غير معروف'}\n\nأغلق هذه النافذة وحاول بعد لحظات.`);
    throw error;
  }
}
