// The button under the chat that shows the project's mobile app on a phone (#122).
//
// A customer talking to the agent is on the chat, often on a phone, and the app's own tab is two taps and a scroll away. So the
// chat carries the way in: once there is an app to show, a button appears above the box where the message is written, and one
// press opens the phone in its own window. It says nothing until there is something to open, and it asks the platform for the
// state with the same read the tab uses — it knows nothing of what builds or runs the app.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { el } from './dom.js';
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { openPreview } from './app-preview.js';

/**
 * How long until the next look. Something is happening — a build, an app to open, a preview running — and the button should
 * follow it closely; with nothing built (or a failed build) the answer changes only when the customer asks the chat for an app,
 * and a minute is soon enough. Every open project page asks, so on a platform of thousands of pages the quiet state is almost all
 * of them, and a fixed fifteen seconds was most of the traffic to this route. Jittered so pages opened together do not ask together.
 */
export const BUSY_POLL_MS = 15_000;
export const QUIET_POLL_MS = 60_000;
export function pollDelay(state, random = Math.random) {
  if (state === 'building' || state === 'ready' || state === 'previewing') return BUSY_POLL_MS;
  return QUIET_POLL_MS + Math.floor(random() * 15_000);
}

export function createAppChip({ node, api, projectId }) {
  let status = null;
  let busy = false;
  let timer = null;
  let note = '';
  let blockedUrl = '';

  const paint = () => {
    node.replaceChildren();
    const state = status?.state;
    const shown = state === 'ready' || state === 'previewing' || state === 'building';
    node.classList.toggle('hidden', !shown);
    if (!shown) return;
    const button = el('button', 'app-chip-btn');
    button.type = 'button';
    if (state === 'building') {
      button.disabled = true;
      button.textContent = 'جارٍ بناء التطبيق…';
    } else {
      button.textContent = state === 'previewing' ? '📱 افتح الهاتف' : '📱 عرض التطبيق';
      button.disabled = busy;
      button.onclick = open;
    }
    node.append(button);
    if (note) node.append(el('span', 'app-chip-note', note));
    if (blockedUrl) {
      const link = el('a', 'app-chip-link', 'افتح الهاتف');
      link.href = blockedUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      node.append(link);
    }
  };

  const read = async () => {
    const id = projectId();
    if (!id) {
      status = null;
      paint();
      return;
    }
    try {
      const next = await api(`/api/projects/${encodeURIComponent(id)}/app`);
      if (id === projectId()) status = next;
    } catch {
      // Unreadable now: the chip keeps what it last knew, and the next read tries again.
    }
    if (!projectId()) status = null;
    paint();
  };

  /** The press opens the window itself (`openPreview`), so no browser takes it for a popup. */
  const open = () => {
    if (busy) return;
    busy = true;
    note = '';
    blockedUrl = '';
    const opening = openPreview(api, projectId(), status?.state === 'previewing' ? 'viewer' : 'preview');
    paint();
    opening
      .then((result) => {
        if (!result.opened) {
          blockedUrl = result.url;
          note = 'منع المتصفح فتح النافذة:';
        }
      })
      .catch((error) => {
        note = error.message ?? 'تعذّر فتح المعاينة الآن';
      })
      .finally(() => {
        busy = false;
        void read();
      });
  };

  return {
    /** Starts reading; safe to call again, e.g. when the project changes. Reads at once, then while the page is visible. */
    start() {
      note = '';
      blockedUrl = '';
      void read();
      if (timer) return;
      // One look at a time, and the next one scheduled from what the last one saw.
      const tick = async () => {
        if (!document.hidden) await read();
        timer = setTimeout(() => { void tick(); }, pollDelay(status?.state));
      };
      timer = setTimeout(() => { void tick(); }, pollDelay(status?.state));
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      status = null;
      paint();
    },
  };
}
