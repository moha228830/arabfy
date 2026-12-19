/**
 * One rule for every tap that goes somewhere: answer at once, do the work once,
 * and let the newest tap win.
 *
 * A control that waits for a fetch before it touches the screen looks, to a
 * finger on a slow phone, exactly like a control that was never pressed — and
 * the finger presses again. This module is the small pure half of the fix: it
 * knows nothing about the page. The page draws the answer (the selected state,
 * the progress bar, a placeholder) in the same turn as the tap and asks this
 * for the other two halves: «is this the same thing already under way» and
 * «is the thing I am about to paint still the one that was asked for».
 */

/**
 * Lanes of work, one in flight per lane.
 *
 * A lane is a place a person is going *to*: the workspace tabs are one lane, the
 * bottom bar another, the dialogs a third. Within a lane:
 *
 * - the same target again while it is still being fetched is ignored (the second
 *   tap is not a second request);
 * - a different target supersedes the first: its signal is aborted and its
 *   `current()` turns false, so whatever it was waiting for is dropped on arrival
 *   instead of landing under the newer choice.
 *
 * The same target again *after* it settled is a new tap and runs normally.
 */
export function createLanes() {
  const lanes = new Map();
  return {
    /**
     * Starts a turn. `duplicate` is true when this exact target is already in
     * flight on the lane and nothing was started; otherwise the turn carries
     * `signal`, `current()` and `end()`.
     */
    begin(lane, target) {
      const running = lanes.get(lane);
      if (running !== undefined && running.target === target) return { duplicate: true };
      running?.controller.abort();
      const entry = { target, controller: new AbortController() };
      lanes.set(lane, entry);
      return {
        duplicate: false,
        signal: entry.controller.signal,
        /** Still the newest turn on the lane: false once superseded, or ended. */
        current: () => lanes.get(lane) === entry,
        /** Frees the lane for this target, unless a newer turn already took it. */
        end: () => { if (lanes.get(lane) === entry) lanes.delete(lane); },
      };
    },
    /** Whether the target is in flight now. */
    busy(lane, target) {
      const running = lanes.get(lane);
      return running !== undefined && (target === undefined || running.target === target);
    },
  };
}

/**
 * Starts downloading modules a tap will need, once each, without running them.
 *
 * `modulepreload` fetches and parses into the module map, so the later
 * `import()` resolves from memory. Called on idle, and again on `pointerdown` or
 * hover for the module a particular control opens, so the first tap does not
 * wait for a download. Safe to call repeatedly and where there is no document.
 */
export function preloadModules(urls, doc = globalThis.document) {
  const added = [];
  if (doc === undefined) return added;
  for (const url of urls) {
    if (doc.querySelector(`link[rel="modulepreload"][href="${url}"]`) !== null) continue;
    const link = doc.createElement('link');
    link.rel = 'modulepreload';
    link.href = url;
    doc.head.append(link);
    added.push(url);
  }
  return added;
}

/**
 * Marks exactly one control of a group as the chosen one, in the tap's own turn.
 *
 * The state is written before any work starts, which is the whole point: a tab
 * that lights up after its content arrives is a tab that seemed not to react.
 * `attribute` is the one the group already uses for its state (`aria-selected`
 * for tabs, `aria-current` for navigation); `className` keeps the existing
 * styling hook (`on`).
 */
export function select(group, chosen, { className = 'on', attribute } = {}) {
  for (const control of group) {
    const on = control === chosen;
    if (className !== undefined) control.classList.toggle(className, on);
    if (attribute === 'aria-selected') control.setAttribute('aria-selected', String(on));
    else if (attribute === 'aria-current') {
      if (on) control.setAttribute('aria-current', 'page');
      else control.removeAttribute('aria-current');
    }
  }
}

/**
 * Runs `run` after the browser has had a frame to paint what the tap already
 * changed.
 *
 * The selected state and the progress bar are written in the tap's own task, but
 * a browser paints between tasks: if the heavy part (rendering a list, building a
 * project's view) runs in the same task, the press is only shown once that has
 * finished — 400 ms later on a slow phone, which is exactly «it did nothing».
 * Yielding one frame first costs the work ~16 ms and shows the press at once. A
 * timer backs the frame up for a tab in the background, where frames never come.
 */
export function afterPaint(run, host = globalThis) {
  return new Promise((resolve, reject) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      try { resolve(run()); } catch (error) { reject(error); }
    };
    if (typeof host.requestAnimationFrame === 'function') host.requestAnimationFrame(() => host.setTimeout(go, 0));
    host.setTimeout(go, 120);
  });
}
