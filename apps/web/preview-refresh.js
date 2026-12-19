/**
 * When the draft preview is reloaded (#295).
 *
 * One rule, asked by every caller: a write by the engine, a saved version, a changed picture, a restored version, the end of
 * a build and the reload button. Before it each caller had its own, the new engine's writes reached none of them, and the
 * throttle dropped the last write of a burst — so the final file of a build was the one never shown.
 *
 * It owns no DOM and no clock: the page hands it those, and the tests hand it their own.
 */

/** At most one automatic reload in this long. A burst costs two: its first write at once, its last when the gap closes. */
export const PREVIEW_REFRESH_GAP_MS = 4000;

/**
 * How long a bridge that was asked to reload has to say it heard before the whole frame is reloaded instead. It answers
 * at once, before reloading: a page that takes ten seconds to compile is not mistaken for a frame with no bridge in it.
 */
export const PREVIEW_REFRESH_ANSWER_MS = 1500;

/**
 * @param {object} deps
 * @param {() => number} deps.now
 * @param {(run: () => void, ms: number) => unknown} deps.setTimer
 * @param {(id: unknown) => void} deps.clearTimer
 * @param {() => boolean} deps.armed whether the merchant is selecting an element: a reload would discard the selection.
 * @param {() => boolean} deps.tellFrame asks the bridge inside the frame to reload where the merchant is; `false` when no bridge can be reached.
 *   The page calls `heard()` when the bridge acknowledges: the frame may be showing a page with no bridge in it, and a request nobody heard must not be the end of it.
 * @param {() => void} deps.reloadFrame reloads the whole frame: loses the merchant's place, so only when `tellFrame` cannot.
 */
export function createPreviewRefresh(deps) {
  let last = -Infinity;
  let timer = null;
  let unanswered = null;
  /** A reload is wanted and has not happened: the throttle or the picker is holding it. */
  let owed = false;
  /** The project whose versions are being watched, and its newest one. */
  let watched = null;
  let newest = null;

  function cancel() {
    if (timer !== null) { deps.clearTimer(timer); timer = null; }
  }

  function reload() {
    cancel();
    owed = false;
    last = deps.now();
    if (unanswered !== null) { deps.clearTimer(unanswered); unanswered = null; }
    if (!deps.tellFrame()) { deps.reloadFrame(); return; }
    unanswered = deps.setTimer(() => { unanswered = null; deps.reloadFrame(); }, PREVIEW_REFRESH_ANSWER_MS);
  }

  function settle() {
    timer = null;
    if (!owed) return;
    // Held, not dropped: `released` pays it the moment the selection ends.
    if (deps.armed()) return;
    reload();
  }

  function request() {
    owed = true;
    if (deps.armed() || timer !== null) return;
    const since = deps.now() - last;
    if (since >= PREVIEW_REFRESH_GAP_MS) { reload(); return; }
    timer = deps.setTimer(settle, PREVIEW_REFRESH_GAP_MS - since);
  }

  return {
    /** Something changed on disk. Reloads now, or as soon as the gap and the picker allow — never not at all. */
    request,
    /** The merchant asked: no throttle, no waiting. */
    now() {
      reload();
    },
    /** The bridge said it heard the request and is reloading. */
    heard() {
      if (unanswered !== null) { deps.clearTimer(unanswered); unanswered = null; }
    },
    /** The merchant finished selecting. Pays a reload that was held for them. */
    released() {
      if (owed && timer === null) settle();
    },
    /**
     * The newest saved version the page has read for a project. A new one is a build step that finished: its files are on
     * disk. The first reading of a project is its history, not news.
     */
    version(projectId, key) {
      if (projectId !== watched) { watched = projectId; newest = key; return; }
      if (key === null || key === newest) return;
      newest = key;
      request();
    },
  };
}
