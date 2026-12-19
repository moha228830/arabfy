// What every tab of the operator's portal shares (#220, #221): the one fetch, a toast, the guarded action, a text field and the
// tab registration. A tab file imports this and nothing from the customer's page; it never builds markup from a string.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { el, UI_LOCALE } from './dom.js';

/** The portal's fetch: the super token on `/api/super/` and nowhere else; JSON in, parsed JSON out, the server's sentence as the error. */
export const api = (path, options) => window.SuperPortal.api(path, options);
/** A file read with the session, as a blob: URL (#253). */
export const file = (path) => window.SuperPortal.file(path);

/** A line of text that goes away by itself. */
export function toast(text, ms = 3200) {
  const node = el('div', 'toast', text);
  node.setAttribute('role', 'status');
  document.body.append(node);
  setTimeout(() => { node.remove(); }, ms);
}

/** Runs one action: its answer (true when it answers nothing), or false after saying why it failed. */
export async function act(work) {
  try {
    return (await work()) ?? true;
  } catch (error) {
    toast(error.message ?? 'تعذّر تنفيذ الإجراء.');
    return false;
  }
}

/** Dollars, said as the customer's page says them. */
export const money = (amount) => `${Number(amount).toLocaleString(UI_LOCALE)} دولار`;

/** A text field in the operator's screens, defined once. */
export function field(placeholder, type = 'text') {
  const input = el('input', 'super-field');
  input.placeholder = placeholder;
  input.type = type;
  input.setAttribute('aria-label', placeholder);
  return input;
}

/** A closed list of choices; `options` is [value, label] pairs. */
export function select(options, label) {
  const node = el('select', 'super-field');
  if (label) node.setAttribute('aria-label', label);
  for (const [value, text] of options) {
    const option = el('option', '', text);
    option.value = value;
    node.append(option);
  }
  return node;
}

/** A button that does nothing else. */
export function button(label, className = 'bordered') {
  const node = el('button', className, label);
  node.type = 'button';
  return node;
}

/** A section heading with an optional sentence under it. */
export function head(title, note) {
  const box = el('div', 'super-head');
  box.append(el('h2', '', title));
  if (note) box.append(el('p', 'note', note));
  return box;
}

/** A panel: the one frame every row and group of the portal sits in. */
export function panel(...children) {
  const node = el('div', 'super-panel');
  node.append(...children);
  return node;
}

/** A sentence in the place of a list that has nothing in it, or that failed: never an empty box. */
export function said(text, tone = '') {
  const node = el('p', `super-said ${tone}`.trim(), text);
  if (tone === 'bad') node.setAttribute('role', 'alert');
  return node;
}

/** Adds a screen to the portal. The module is loaded after `super.js`, so the portal exists. */
export function registerTab(id, title, render) {
  window.SuperPortal.registerTab({ id, title, render });
}
