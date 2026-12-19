// The operator's portal (#220): password, then the security key, then whatever tabs have been registered.
//
// This file owns the door and the shell. It knows no screen: a tab is added with
//
//   window.SuperPortal.registerTab({ id, title, render(container, api) })
//
// where `api(path, { method, body })` is a fetch that carries the super session's bearer token, answers parsed JSON, and
// throws an Error whose message is the server's sentence. The token lives in sessionStorage (this tab, this visit) and
// is never sent anywhere but `/api/super/`.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { createAdminMfa } from './admin-mfa.js';

const KEY = 'nobel.super.session';
const tabs = new Map();
const state = { token: '', email: '', active: '' };

const $ = (id) => document.querySelector(`#${id}`);
const stored = {
  read() {
    try { return JSON.parse(sessionStorage.getItem(KEY) ?? 'null'); } catch { return null; }
  },
  write(value) {
    try { if (value === null) sessionStorage.removeItem(KEY); else sessionStorage.setItem(KEY, JSON.stringify(value)); } catch { /* storage refused: the session lives until the page closes */ }
  },
};

/** The one fetch: bearer token, JSON in and out, the server's own sentence as the error. */
async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(state.token === '' ? {} : { authorization: `Bearer ${state.token}` }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && state.token !== '' && path !== '/api/super/auth/login') signedOut('انتهت الجلسة؛ سجّل الدخول مجددًا.');
    const error = new Error(data.error ?? `تعذّر الطلب (${String(response.status)})`);
    error.code = data.code;
    error.status = response.status;
    throw error;
  }
  return data;
}

const ensureKey = createAdminMfa({ api, currentToken: () => state.token });

/** A file the operator reads with the session (#253: a request's logo or voice note), as a blob: URL for the page. */
async function file(path) {
  const response = await fetch(path, { headers: state.token === '' ? {} : { authorization: `Bearer ${state.token}` } });
  if (!response.ok) throw new Error(`تعذّر تحميل الملف (${String(response.status)})`);
  return URL.createObjectURL(await response.blob());
}

/** A request that, when the platform asks for the key, asks the person once and repeats a read — never a write. */
async function guarded(path, options) {
  try {
    return await api(path, options);
  } catch (error) {
    if (error.code !== 'admin-mfa-required' || (options?.method ?? 'GET') !== 'GET') throw error;
    await ensureKey(state.token);
    return api(path, options);
  }
}

function show(which) {
  $('super-login').hidden = which !== 'login';
  $('super-shell').hidden = which !== 'shell';
}

function signedOut(message = '') {
  state.token = '';
  state.email = '';
  stored.write(null);
  $('super-note').textContent = message;
  $('super-password').value = '';
  show('login');
}

function drawTabs() {
  const bar = $('super-tabs');
  bar.replaceChildren();
  for (const tab of tabs.values()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = `super-tab-${tab.id}`;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(tab.id === state.active));
    button.setAttribute('aria-controls', 'super-view');
    button.textContent = tab.title;
    button.addEventListener('click', () => { open(tab.id); });
    bar.append(button);
  }
  // `open` replaces the view's children, and the «no sections» note lives there: after the first tab it is gone.
  const empty = $('super-empty');
  if (empty !== null) empty.hidden = tabs.size > 0;
}

function open(id) {
  const tab = tabs.get(id);
  if (tab === undefined) return;
  state.active = id;
  drawTabs();
  const view = $('super-view');
  // The «no tabs» line stays in the document, hidden: the strip redraws against it, and a tab's screen is drawn beside it.
  const empty = $('super-empty');
  empty.hidden = true;
  view.replaceChildren(empty);
  const container = document.createElement('div');
  view.append(container);
  Promise.resolve(tab.render(container, guarded)).catch((error) => {
    const note = document.createElement('p');
    note.className = 'super-empty';
    note.setAttribute('role', 'alert');
    note.textContent = error.message;
    container.replaceChildren(note);
  });
}

/** What another script calls to add a screen. An id is registered once. */
function registerTab(tab) {
  if (typeof tab?.id !== 'string' || typeof tab.title !== 'string' || typeof tab.render !== 'function') throw new TypeError('registerTab({ id, title, render })');
  if (tabs.has(tab.id)) throw new Error(`tab ${tab.id} is already registered`);
  tabs.set(tab.id, tab);
  drawTabs();
  if (state.active === '' && state.token !== '') open(tab.id);
}
window.SuperPortal = Object.freeze({ registerTab, api: guarded, file, key: (mode) => ensureKey(state.token, mode) });

async function enter(token, email) {
  state.token = token;
  state.email = email;
  stored.write({ token, email });
  $('super-who').textContent = email;
  show('shell');
  try {
    await ensureKey(token);
  } catch (error) {
    // A refused or cancelled proof leaves the person in the shell, where the key button asks again.
    $('super-empty').textContent = error.message;
  }
  const first = state.active !== '' && tabs.has(state.active) ? state.active : tabs.keys().next().value;
  if (first !== undefined) open(first);
  else drawTabs();
}

$('super-login-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const submit = $('super-submit');
  submit.disabled = true;
  $('super-note').textContent = '';
  api('/api/super/auth/login', { method: 'POST', body: { email: $('super-email').value.trim(), password: $('super-password').value } })
    .then((answer) => enter(answer.sessionToken, answer.email))
    .catch((error) => { $('super-note').textContent = error.message; })
    .finally(() => { submit.disabled = false; });
});

$('super-logout').addEventListener('click', () => {
  const token = state.token;
  api('/api/super/auth/logout', { method: 'POST', body: {} }).catch(() => undefined).finally(() => {
    if (state.token === token) signedOut();
  });
});

$('super-key').addEventListener('click', () => {
  ensureKey(state.token, 'session').catch((error) => { $('super-empty').textContent = error.message; });
});

const resumed = stored.read();
if (resumed?.token) {
  state.token = resumed.token;
  try {
    const me = await api('/api/super/me');
    await enter(resumed.token, me.email);
  } catch {
    signedOut();
  }
} else {
  show('login');
}
