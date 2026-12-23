// Scripts the layout test runs inside the page, as text (the browser reads them, the compiler need not).
import { z } from 'zod';

/** Starts counting layout shifts, and names what moved. Run before the page's own scripts. */
export const SHIFT_OBSERVER = `
  window.shiftTotal = 0;
  window.shiftWho = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) continue;
      window.shiftTotal += entry.value;
      for (const source of entry.sources || []) {
        const node = source.node;
        window.shiftWho.push((node ? node.tagName + '.' + String(node.className) : '?') + ' y ' + Math.round(source.previousRect.y) + '->' + Math.round(source.currentRect.y) + ' h ' + Math.round(source.previousRect.height) + '->' + Math.round(source.currentRect.height));
      }
    }
  }).observe({ type: 'layout-shift', buffered: true });
`;

export const RESET_SHIFT = 'window.shiftTotal = 0; window.shiftWho = [];';

/** What the page looks like when it is settled: sideways scroll, anything nothing clips that sticks out of the window, broken pictures. */
export const READ_LAYOUT = `(() => {
  const clipped = (el) => {
    for (let up = el.parentElement; up !== null; up = up.parentElement) {
      const style = getComputedStyle(up);
      if (style.visibility === 'hidden' || up.getAttribute('aria-hidden') === 'true' || up.hasAttribute('inert')) return true;
      if (style.overflowX !== 'visible') return true;
    }
    return false;
  };
  const off = [...document.body.querySelectorAll('*')].filter((el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (rect.width === 0 || rect.height === 0 || style.visibility === 'hidden' || style.display === 'none' || style.position === 'fixed') return false;
    return (rect.left < -1 || rect.right > window.innerWidth + 1) && !clipped(el);
  }).slice(0, 5).map((el) => el.tagName.toLowerCase() + '.' + String(el.className));
  return {
    scroll: document.documentElement.scrollWidth,
    window: window.innerWidth,
    broken: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.getAttribute('src')),
    heading: document.querySelector('h1, h2') !== null,
    shift: window.shiftTotal,
    who: window.shiftWho.slice(0, 4),
    off,
  };
})()`;

export const Layout = z.object({
  scroll: z.number(),
  window: z.number(),
  broken: z.array(z.string().nullable()),
  heading: z.boolean(),
  shift: z.number(),
  who: z.array(z.string()),
  off: z.array(z.string()),
});
