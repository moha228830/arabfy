/**
 * «اطلب موقعك — يصلك خلال 24 إلى 48 ساعة» (#253): the third way to start, where the team builds the site.
 *
 * The form takes the business's name, its logo if there is one, a number to call back, what the business is — typed or
 * dictated — and a voice note if the owner would rather say it. The files go first (`POST /api/service-requests/upload`,
 * judged and capped by `serviceUploads.ts`), then the request names them (`kind: 'build'`), and the operator is told.
 * It also gives the AI build box its microphone. This file only wires the page; it holds no price and no rule.
 */
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { attachDictation, canRecord, micFailure, voiceRecorder } from './voice.js';

const byId = (id) => document.querySelector(`#${id}`);
const session = () => { try { return localStorage.getItem('nobel.session'); } catch { return null; } };

/** A phone number someone can be called on, as the server reads it (`normalizePhone`). */
export function phoneOk(phone) {
  const digits = phone.replaceAll(/\D/g, '');
  return /^\+?[\d\s().-]+$/.test(phone) && digits.length >= 7 && digits.length <= 15;
}

/** The request's body, from the form's values and the ids of the files already sent. */
export function orderBody(values, uploads) {
  return {
    kind: 'build',
    name: values.name.trim(),
    phone: values.phone.trim(),
    need: values.need.trim(),
    website: values.website,
    ...(uploads.logo === undefined ? {} : { logo: uploads.logo }),
    ...(uploads.voice === undefined ? {} : { voice: uploads.voice }),
  };
}

const authorised = (headers) => {
  const token = session();
  return token ? { ...headers, authorization: `Bearer ${token}` } : headers;
};

async function upload(kind, blob) {
  const response = await fetch(`/api/service-requests/upload?kind=${kind}`, {
    method: 'POST',
    headers: authorised({ 'content-type': blob.type === '' ? 'application/octet-stream' : blob.type }),
    body: blob,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'تعذّر رفع الملف.');
  return data.upload.id;
}

function boot() {
  const dialog = byId('order-dialog');
  const form = byId('order-form');
  if (dialog === null || form === null) return;
  const failed = byId('order-error');
  const done = byId('order-done');
  const logo = byId('order-logo');
  const voice = byId('order-voice');
  const record = byId('order-record');
  const player = byId('order-voice-player');
  const discard = byId('order-voice-discard');
  const recorder = voiceRecorder();
  let note;
  let sending = false;

  // The AI build box and the business description both take dictation.
  attachDictation(byId('hero-input'), byId('hero-mic'));
  attachDictation(byId('order-need'), byId('order-mic'));

  const fail = (message, field) => {
    failed.textContent = message;
    failed.setAttribute('role', 'alert');
    failed.hidden = false;
    field?.focus();
  };
  const quiet = () => { failed.hidden = true; failed.removeAttribute('role'); };
  const idle = () => { record.textContent = note === undefined ? 'سجّل رسالة صوتية' : 'أعد التسجيل'; record.classList.remove('listening'); };
  const forget = () => { note = undefined; player.hidden = true; discard.hidden = true; player.removeAttribute('src'); idle(); };

  const open = (event) => {
    event?.preventDefault();
    if (typeof dialog.showModal !== 'function') return;
    form.hidden = false;
    done.hidden = true;
    quiet();
    if (!dialog.open) dialog.showModal();
    byId('order-name').focus();
  };
  const close = () => { recorder.cancel(); if (dialog.open) dialog.close(); };
  byId('start-order')?.addEventListener('click', open);
  for (const id of ['order-close', 'order-cancel', 'order-done-close']) byId(id)?.addEventListener('click', close);
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });

  // The logo, shown before it is sent.
  logo.addEventListener('change', () => {
    const file = logo.files?.[0];
    const preview = byId('order-logo-preview');
    preview.hidden = file === undefined;
    if (file !== undefined) preview.src = URL.createObjectURL(file);
  });

  // The voice note: record, stop, hear it, or discard it.
  voice.hidden = !canRecord();
  const toggleRecording = async () => {
    if (recorder.recording()) {
      note = await recorder.stop();
      player.hidden = note === undefined;
      discard.hidden = note === undefined;
      if (note !== undefined) player.src = URL.createObjectURL(note);
      idle();
      return;
    }
    try {
      await recorder.start();
      record.textContent = 'يسجّل… اضغط للإيقاف';
      record.classList.add('listening');
    } catch (error) {
      // No device, or a refusal the browser will not ask about again: each is said, with what to do (voice.js).
      fail(micFailure(error?.name));
    }
  };
  record.addEventListener('click', () => { void toggleRecording(); });
  discard.addEventListener('click', forget);

  const submit = async () => {
    if (sending) return;
    const values = { name: byId('order-name').value, phone: byId('order-phone').value.trim(), need: byId('order-need').value, website: byId('order-website').value };
    if (values.name.trim().length < 2) { fail('اكتب اسم نشاطك.', byId('order-name')); return; }
    if (!phoneOk(values.phone)) { fail('اكتب رقم هاتف صحيحًا نصلك عليه، مثل 50909048 أو 96550909048.', byId('order-phone')); return; }
    if (recorder.recording()) note = await recorder.stop();
    if (values.need.trim().length < 8 && note === undefined) { fail('صِف نشاطك بجملة أو جملتين، أو سجّل رسالة صوتية.', byId('order-need')); return; }
    quiet();
    sending = true;
    const send = byId('order-send');
    send.disabled = true;
    try {
      const uploads = {};
      const file = logo.files?.[0];
      if (file !== undefined) uploads.logo = await upload('logo', file);
      if (note !== undefined) uploads.voice = await upload('voice', note);
      // A voice note alone stands for the description the server asks for.
      if (values.need.trim().length < 8) values.need = 'الوصف في الرسالة الصوتية المرفقة.';
      const response = await fetch('/api/service-requests', {
        method: 'POST',
        headers: authorised({ 'content-type': 'application/json' }),
        body: JSON.stringify(orderBody(values, uploads)),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? 'تعذّر إرسال الطلب. حاول مرة أخرى.');
      form.hidden = true;
      done.hidden = false;
      form.reset();
      byId('order-logo-preview').hidden = true;
      forget();
    } catch (error) {
      fail(error instanceof Error ? error.message : 'تعذّر الاتصال. تحقق من الشبكة وحاول مرة أخرى.');
    } finally {
      sending = false;
      send.disabled = false;
    }
  };
  form.addEventListener('submit', (event) => { event.preventDefault(); void submit(); });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') boot();
