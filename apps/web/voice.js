/**
 * The owner's voice (#253): dictation into a text box, and a voice note recorded for the operator.
 *
 * Dictation is the browser's own speech recognition (`SpeechRecognition`, Chrome, Edge and Safari; Arabic understood),
 * so nothing is sent to a provider of ours and nothing is charged: the words land in the box, where the owner reads and
 * corrects them before sending. A browser without it shows no microphone, and the box works as it always did.
 *
 * The voice note is `MediaRecorder`: WebM or Ogg Opus in Chrome and Firefox, MP4 in Safari — what `serviceUploads.ts`
 * accepts. It is capped at two minutes, kept in the tab until the form is sent, and can be heard and discarded first.
 */

const Recognition = typeof window === 'undefined' ? undefined : (window.SpeechRecognition ?? window.webkitSpeechRecognition);

/** The recognition errors that mean the browser will not listen at all, as against hearing nothing. */
const DICTATION_BLOCKED = new Set(['not-allowed', 'service-not-allowed', 'audio-capture', 'network']);
export const MIC_REFUSED = 'لم نتمكّن من استعمال الميكروفون. اسمح به من المتصفّح، أو اكتب بيدك.';
/** No microphone is connected: the browser never asks for one, so the press would look dead (seen on the owner's machine). */
export const MIC_MISSING = 'لا يوجد ميكروفون موصول بهذا الجهاز. وصّل ميكروفونًا، أو اكتب بيدك.';
/** The site was refused the microphone: the browser does not ask a second time, so the way to allow it is said. */
export const MIC_BLOCKED = 'الميكروفون محجوب لهذا الموقع. اضغط علامة القفل بجانب العنوان واسمح بالميكروفون، ثم أعد المحاولة.';

/** What to tell the owner when a microphone could not be opened, from the browser's own error name or recognition code. */
export function micFailure(reason) {
  if (reason === 'NotFoundError' || reason === 'DevicesNotFoundError' || reason === 'audio-capture') return MIC_MISSING;
  if (reason === 'NotAllowedError' || reason === 'SecurityError' || reason === 'not-allowed' || reason === 'service-not-allowed') return MIC_BLOCKED;
  return MIC_REFUSED;
}

/** Whether this browser can dictate. */
export const canDictate = () => Recognition !== undefined;

/**
 * Adds dictation to a text box through a button: pressed, it listens and appends what it hears; pressed again, or after
 * a pause, it stops. The button says which state it is in, for a screen reader too.
 */
export function attachDictation(box, button, { language = 'ar-SA', listeningLabel = 'يستمع… اضغط للإيقاف', idleLabel = 'تحدّث بدل الكتابة' } = {}) {
  if (!canDictate() || box === null || button === null) {
    if (button !== null) button.hidden = true;
    return () => {};
  }
  button.hidden = false;
  button.setAttribute('aria-label', idleLabel);
  button.title = idleLabel;
  let listening;
  // A press that cannot listen says why, under the box: a refused microphone used to end the press with nothing shown.
  const note = document.createElement('small');
  note.className = 'mic-note';
  note.hidden = true;
  button.parentElement?.after(note);
  const say = (text) => { note.textContent = text; note.hidden = text === ''; if (text === '') note.removeAttribute('role'); else note.setAttribute('role', 'alert'); };
  const stop = () => { listening?.stop(); };
  button.addEventListener('click', () => {
    if (listening !== undefined) { stop(); return; }
    say('');
    const recognition = new Recognition();
    recognition.lang = document.documentElement.lang === 'en' ? 'en-US' : language;
    recognition.interimResults = false;
    recognition.continuous = true;
    const before = box.value;
    let heard = '';
    recognition.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        if (event.results[index].isFinal) heard += event.results[index][0].transcript;
      }
      box.value = [before.trimEnd(), heard.trim()].filter(Boolean).join(before.trim() === '' ? '' : ' ');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    };
    recognition.onend = () => {
      listening = undefined;
      button.classList.remove('listening');
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', idleLabel);
      button.title = idleLabel;
    };
    recognition.onerror = (event) => {
      // Silence and the owner's own stop are not failures; a refused or missing microphone, or no service, is.
      if (DICTATION_BLOCKED.has(event?.error)) say(micFailure(event.error));
      recognition.onend?.();
    };
    listening = recognition;
    button.classList.add('listening');
    button.setAttribute('aria-pressed', 'true');
    button.setAttribute('aria-label', listeningLabel);
    button.title = listeningLabel;
    try { recognition.start(); } catch { recognition.onend(); }
  });
  return stop;
}

/** The longest voice note: two minutes. */
export const MAX_NOTE_MS = 120_000;

/** Whether this browser can record a voice note. */
export const canRecord = () => typeof window !== 'undefined' && typeof window.MediaRecorder === 'function' && navigator.mediaDevices?.getUserMedia !== undefined;

/**
 * A voice note recorder: `start()` asks for the microphone and records, `stop()` resolves with the recording as a Blob
 * (or undefined when nothing was recorded), and it stops by itself at `MAX_NOTE_MS`. The microphone is released on stop.
 */
export function voiceRecorder() {
  let recorder;
  let stream;
  let chunks = [];
  let timer;
  let finished;
  const release = () => {
    clearTimeout(timer);
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
  };
  return {
    recording: () => recorder?.state === 'recording',
    async start() {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunks = [];
      recorder = new MediaRecorder(stream);
      finished = new Promise((resolve) => {
        recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
        recorder.onstop = () => {
          release();
          resolve(chunks.length === 0 ? undefined : new Blob(chunks, { type: recorder.mimeType === '' ? 'audio/webm' : recorder.mimeType }));
        };
      });
      recorder.start();
      timer = setTimeout(() => { if (recorder?.state === 'recording') recorder.stop(); }, MAX_NOTE_MS);
    },
    async stop() {
      if (recorder?.state === 'recording') recorder.stop();
      return finished;
    },
    cancel() {
      if (recorder?.state === 'recording') recorder.stop();
      release();
    },
  };
}
