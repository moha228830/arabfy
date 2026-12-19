/**
 * The new engine's two cards in the chat (#224): the question it asks, and the
 * next steps the fast lane offers after a reply.
 *
 * ## The question
 *
 * The engine may ask several questions at once, each one choice or many, with
 * a longer note, a recommended option, or no options at all. It used to reach
 * the merchant as bulleted prose in the chat, and a first turn waited 54
 * minutes on an answer nobody saw as a question. Now it is a card, one step per
 * question, opened once as a popup over the page; «أجيب لاحقًا» leaves it
 * pinned above the composer.
 *
 * An answer is a message, as the single-question card's is: the card writes a
 * readable summary — one line per question, `question — choice + choice` — and
 * sends it through the page's own composer, so the queue, the retry and the
 * transcript are the ones every message takes. The server reads the same lines
 * back to answer each question by its id (`answerFor`, `cardAnswerText` in
 * `src/engines/dsh/session.ts`); the two shapes are pinned by a test.
 *
 * ## The next steps
 *
 * Buttons under the chat, each sending its `request` as the merchant's next
 * message. No price on them: a step costs what any request costs.
 *
 * Every string here is model output and is set through `textContent`, never
 * markup.
 */

// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { el, UI_LOCALE } from './dom.js';

/** Between a question and its answer on one line; mirrors `ANSWER_SEPARATOR`. */
export const ANSWER_SEPARATOR = ' — ';
/** Between the parts of one answer; mirrors `ANSWER_JOIN`. */
export const ANSWER_JOIN = ' + ';
/** What a step with no pick says when the merchant hands every choice back. */
export const YOUR_CALL = 'اختر ما تراه مناسبًا';

/** The summary the card sends: one line per answered question. */
export function cardAnswerText(answers) {
  return answers.map((one) => `${one.ask}${ANSWER_SEPARATOR}${one.parts.join(ANSWER_JOIN)}`).join('\n');
}

/** The engine's own words: shown as written, never run through the interface's translation (`i18n.js`). */
const said = (tag, className, text) => {
  const node = el(tag, className, text);
  node.setAttribute('translate', 'no');
  return node;
};

/**
 * One card for one question set. `onAnswer(text)` sends; `onLater` is offered
 * only where the card can step aside (the popup). `disabled()` is read on every
 * press, so a send in flight is never doubled.
 */
export function createQuestionCard(question, { onAnswer, onLater, disabled = () => false }) {
  const steps = Array.isArray(question.steps) && question.steps.length > 0 ? question.steps : [question];
  const picks = steps.map(() => new Set());
  const own = steps.map(() => '');
  let at = 0;

  const card = el('section', 'engine-ask');
  card.setAttribute('aria-live', 'polite');

  const partsOf = (index) => {
    const step = steps[index];
    const parts = step.options.filter((_, k) => picks[index].has(k)).map((option) => option.label);
    // One line per question is the answer's shape (`answerFor`): words typed over several lines join into one.
    const typed = own[index].replaceAll(/\s+/g, ' ').trim();
    if (typed !== '') parts.push(typed);
    return parts;
  };

  const send = (answers) => {
    if (disabled()) return;
    onAnswer(cardAnswerText(answers));
  };

  const recommendedAll = () =>
    steps.map((step, index) => {
      const chosen = partsOf(index);
      if (chosen.length > 0) return { ask: step.ask, parts: chosen };
      const recommended = step.options.filter((option) => option.recommended === true).map((option) => option.label);
      return { ask: step.ask, parts: recommended.length > 0 ? recommended : [YOUR_CALL] };
    });

  function draw() {
    const step = steps[at];
    const many = step.select === 'many';
    card.replaceChildren();

    const head = el('div', 'engine-ask-head');
    head.append(el('span', 'engine-ask-bell', '؟'));
    head.append(el('b', '', steps.length > 1
      ? `المحرّك يحتاج قرارك — سؤال ${(at + 1).toLocaleString(UI_LOCALE)} من ${steps.length.toLocaleString(UI_LOCALE)}`
      : 'المحرّك يحتاج قرارك'));
    if (steps.length > 1) {
      const track = el('span', 'engine-ask-track');
      steps.forEach((_, k) => track.append(el('i', k <= at ? 'on' : '')));
      head.append(track);
    }
    card.append(head);

    const body = el('div', 'engine-ask-body');
    if (step.header) body.append(said('span', 'engine-ask-chip', step.header));
    body.append(said('p', 'engine-ask-q', step.ask));
    if (step.detail) body.append(said('p', 'engine-ask-detail', step.detail));

    const list = el('div', 'engine-ask-options');
    list.setAttribute('role', many ? 'group' : 'radiogroup');
    step.options.forEach((option, k) => {
      const row = el('button', `engine-ask-option${many ? ' many' : ''}`);
      row.type = 'button';
      row.setAttribute('role', many ? 'checkbox' : 'radio');
      row.setAttribute('aria-checked', String(picks[at].has(k)));
      row.append(el('span', 'engine-ask-mark'));
      const label = el('span', 'engine-ask-label');
      label.append(said('span', '', option.label));
      if (option.recommended === true) label.append(el('span', 'engine-ask-rec', 'مُوصى به'));
      row.append(label);
      if (option.outcome) row.append(said('span', 'engine-ask-outcome', option.outcome));
      row.onclick = () => {
        if (!many) picks[at].clear();
        if (many && picks[at].has(k)) picks[at].delete(k);
        else picks[at].add(k);
        draw();
      };
      list.append(row);
    });
    body.append(list);

    const other = el('textarea', 'engine-ask-other');
    other.rows = 1;
    other.id = `engine-ask-other-${at}`;
    other.placeholder = step.options.length === 0 ? 'اكتب إجابتك…' : 'أو اكتب إجابة أخرى…';
    other.value = own[at];
    other.setAttribute('aria-label', 'إجابة أخرى');
    body.append(other);

    const acts = el('div', 'engine-ask-acts');
    const last = at === steps.length - 1;
    const next = el('button', 'engine-ask-next', last ? 'أرسل وتابع البناء' : 'التالي');
    next.type = 'button';
    const ready = () => partsOf(at).length > 0;
    next.disabled = !ready();
    other.oninput = () => {
      own[at] = other.value;
      next.disabled = !ready();
    };
    next.onclick = () => {
      if (!ready()) return;
      if (!last) {
        at += 1;
        draw();
        return;
      }
      send(steps.map((one, index) => ({ ask: one.ask, parts: partsOf(index) })));
    };
    acts.append(next);
    if (at > 0) {
      const back = el('button', 'engine-ask-link', 'السابق');
      back.type = 'button';
      back.onclick = () => { at -= 1; draw(); };
      acts.append(back);
    }
    const all = el('button', 'engine-ask-link', steps.length > 1 ? 'الموصى به لكل الأسئلة وابدأ' : 'اختر الموصى به وابدأ');
    all.type = 'button';
    all.onclick = () => { send(recommendedAll()); };
    acts.append(all);
    if (onLater) {
      const later = el('button', 'engine-ask-link engine-ask-later', 'أجيب لاحقًا');
      later.type = 'button';
      later.onclick = onLater;
      acts.append(later);
    }
    body.append(acts);
    body.append(el('p', 'engine-ask-foot', 'البناء متوقّف حتّى تجيب، ولا يُحتسب وقتٌ ولا تكلفة أثناء الانتظار.'));
    card.append(body);
  }

  draw();
  return card;
}

const POPPED_KEY = 'nobel.question-popped';
const POPPED_KEEP = 30;

/** Whether this browser already opened this question as a popup — so it opens once, never on every visit. */
export function poppedBefore(projectId, ask) {
  try {
    const seen = JSON.parse(localStorage.getItem(POPPED_KEY) ?? '[]');
    return Array.isArray(seen) && seen.includes(`${projectId}|${ask}`);
  } catch {
    return false;
  }
}

export function markPopped(projectId, ask) {
  try {
    const seen = JSON.parse(localStorage.getItem(POPPED_KEY) ?? '[]');
    const list = Array.isArray(seen) ? seen.filter((one) => one !== `${projectId}|${ask}`) : [];
    list.push(`${projectId}|${ask}`);
    localStorage.setItem(POPPED_KEY, JSON.stringify(list.slice(-POPPED_KEEP)));
  } catch {
    // Storage refused: the popup may open again on a later visit, which is the lesser fault.
  }
}

const TITLE_MARKS = ['(١) سؤال بانتظارك — ', '(1) A question awaits you — '];

/**
 * The tab's title says a question waits, so a merchant on another tab sees it —
 * in the interface's language, since the translation reaches the page and not
 * the title.
 */
export function markTitle(waiting) {
  const mark = document.documentElement.lang === 'en' ? TITLE_MARKS[1] : TITLE_MARKS[0];
  const worn = TITLE_MARKS.find((one) => document.title.startsWith(one));
  const bare = worn === undefined ? document.title : document.title.slice(worn.length);
  document.title = waiting ? `${mark}${bare}` : bare;
}

/** The fast lane's next steps as buttons; `onPick(request)` sends one. */
export function drawSuggestions(host, suggestions, onPick, disabled = () => false) {
  host.replaceChildren();
  if (!Array.isArray(suggestions) || suggestions.length === 0) return false;
  const head = el('div', 'engine-next-head');
  head.append(el('b', '', 'الخطوة التالية'), el('span', '', 'اضغط اقتراحًا أو اكتب طلبك بكلامك'));
  host.append(head);
  for (const one of suggestions) {
    const button = said('button', 'engine-next-step', one.title);
    button.type = 'button';
    button.title = one.request;
    button.onclick = () => { if (!disabled()) onPick(one.request); };
    host.append(button);
  }
  return true;
}

/**
 * The page's side of both cards, kept here so the page holds only its wiring.
 *
 * `page` is what the page lends: `send(text)` puts words in its composer and
 * sends them; `sending()` says a send is in flight; `projectId()`; `openModal`
 * and `closeModal`; `onModalClose(fn)` sets the page's one modal cleanup; and
 * `redraw()` asks the page to draw its current question again.
 */
export function createEngineChat(page) {
  const card = document.querySelector('#ask-card');
  const next = document.querySelector('#engine-next');
  let shown = '';
  let popup = false;
  let stepsKey = '';

  /** The question is gone — answered, withdrawn, or another project: title and card at rest. */
  function leave() {
    markTitle(false);
    shown = '';
    card.classList.remove('engine-steps');
    card.querySelector('.engine-ask')?.remove();
    if (popup) page.closeModal();
  }

  /**
   * Opened once as a popup — the first time this browser sees the question —
   * and otherwise pinned in the question's row above the composer. Drawn once
   * per question, so a poll every two seconds never wipes the picks being made.
   */
  function drawQuestion(question, fresh) {
    const projectId = page.projectId();
    const key = JSON.stringify([projectId, question.ask]);
    markTitle(true);
    next.classList.add('hidden');
    if (fresh && !poppedBefore(projectId, question.ask)) {
      markPopped(projectId, question.ask);
      card.classList.add('hidden');
      page.openModal((sheet) => {
        sheet.classList.add('engine-ask-sheet');
        sheet.replaceChildren(createQuestionCard(question, {
          onAnswer: (text) => { page.closeModal(); page.send(text); },
          onLater: page.closeModal,
          disabled: page.sending,
        }));
      });
      popup = true;
      // Closed by «أجيب لاحقًا», the backdrop or another dialog: the card stays, pinned.
      page.onModalClose(() => {
        document.querySelector('#modal-sheet').classList.remove('engine-ask-sheet');
        popup = false;
        shown = '';
        page.redraw();
      });
      return;
    }
    if (popup) {
      card.classList.add('hidden');
      return;
    }
    if (shown === key && card.querySelector('.engine-ask') !== null) return;
    shown = key;
    card.classList.add('engine-steps');
    card.querySelector('.engine-ask')?.remove();
    card.append(createQuestionCard(question, { onAnswer: page.send, disabled: page.sending }));
  }

  /** The fast lane's next steps: buttons under the chat while nothing runs and nothing is asked. */
  function nextSteps(suggestions, busy) {
    const list = busy || !Array.isArray(suggestions) ? [] : suggestions;
    const key = JSON.stringify([page.projectId(), list]);
    if (key === stepsKey) return;
    stepsKey = key;
    next.classList.toggle('hidden', !drawSuggestions(next, list, page.send, page.sending));
  }

  /** A request was accepted: the last reply's next steps are retired with it. */
  function sent() {
    next.classList.add('hidden');
    stepsKey = '';
  }

  return { drawQuestion, leave, nextSteps, sent };
}
