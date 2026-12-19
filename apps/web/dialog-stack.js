const dialogs = [];
const background = new Map();
let previousOverflow;

function dialogControls(element) {
  return [...element.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')]
    .filter((control) => !control.closest('[inert]') && control.getClientRects().length > 0);
}

function syncDialogs() {
  const top = dialogs.at(-1)?.element;
  if (!top) {
    for (const [element, inert] of background) element.inert = inert;
    background.clear();
    document.body.style.overflow = previousOverflow ?? '';
    return;
  }
  for (const element of document.body.children) {
    if (!background.has(element)) background.set(element, element.inert);
    element.inert = element !== top;
  }
}

/** One focus owner, including a confirmation opened above another dialog. */
export function activateDialog(element, onEscape) {
  if (dialogs.some((held) => held.element === element)) return;
  if (dialogs.length === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  dialogs.push({ element, onEscape, returnFocus: document.activeElement });
  element.tabIndex = -1;
  syncDialogs();
  // An alert may deliberately focus its explanation before joining the stack.
  if (!element.contains(document.activeElement)) (dialogControls(element)[0] ?? element).focus();
}

export function deactivateDialog(element) {
  const index = dialogs.findIndex((held) => held.element === element);
  if (index < 0) return;
  const wasTop = index === dialogs.length - 1;
  const [held] = dialogs.splice(index, 1);
  syncDialogs();
  if (wasTop) {
    const target = held.returnFocus;
    if (target?.isConnected && target.getClientRects().length > 0 && !target.closest('[inert]')) target.focus();
    else dialogs.at(-1)?.element.focus();
  }
}

document.addEventListener('keydown', (event) => {
  const top = dialogs.at(-1);
  if (!top) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    top.onEscape?.();
  } else if (event.key === 'Tab') {
    const controls = dialogControls(top.element);
    const first = controls[0] ?? top.element;
    const last = controls.at(-1) ?? top.element;
    if (!top.element.contains(document.activeElement) || document.activeElement === top.element
      || (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }
}, true);
