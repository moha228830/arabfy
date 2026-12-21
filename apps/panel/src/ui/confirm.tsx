// The panel's own "are you sure?" (replaces the browser's confirm box, which cannot be styled, translated or
// tested, and which a browser may refuse to show). `ask` resolves true or false; `dialog` is drawn by the
// caller. The dialog traps the keyboard inside itself, Escape and the backdrop answer "no", focus starts on the
// safe button ("Cancel") and returns to where it was, and both buttons are named in words.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement, type ReactPortal } from 'react';
import { createPortal } from 'react-dom';
import { usePanel } from './context.tsx';

interface Pending {
  readonly text: string;
  readonly yes: string | undefined;
  readonly resolve: (answer: boolean) => void;
}

export interface Confirm {
  /** Asks; resolves true only when the person pressed the confirming button. A second question waits for the first. */
  readonly ask: (text: string, yesLabel?: string) => Promise<boolean>;
  /** Put this in the screen's output. */
  readonly dialog: ReactPortal | null;
}

export function useConfirm(): Confirm {
  const [pending, setPending] = useState<Pending | undefined>(undefined);
  const ask = useCallback(
    (text: string, yes?: string) =>
      new Promise<boolean>((resolve) => {
        setPending((was) => {
          was?.resolve(false);
          return { text, yes, resolve };
        });
      }),
    [],
  );
  const answer = useCallback((value: boolean) => {
    setPending((was) => {
      was?.resolve(value);
      return undefined;
    });
  }, []);
  // Drawn in the body, whatever the place the screen put it (a table row cannot hold a box).
  return { ask, dialog: pending === undefined ? null : createPortal(<ConfirmDialog text={pending.text} yes={pending.yes} onAnswer={answer} />, document.body) };
}

function ConfirmDialog({ text, yes, onAnswer }: { readonly text: string; readonly yes: string | undefined; readonly onAnswer: (answer: boolean) => void }): ReactElement {
  const { tr } = usePanel();
  const titleId = useId();
  const bodyId = useId();
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    cancel.current?.focus();
    return () => before?.focus();
  }, []);

  function keys(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onAnswer(false);
      return;
    }
    if (event.key !== 'Tab') return;
    // Two buttons and nothing else: Tab and Shift+Tab walk between them and never leave the box.
    const stops = [...(box.current?.querySelectorAll<HTMLElement>('button') ?? [])];
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <>
      <div className="confirm-backdrop" aria-hidden="true" onClick={() => onAnswer(false)} />
      <div ref={box} className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId} onKeyDown={keys}>
        <h2 id={titleId}>{tr('confirm.title')}</h2>
        <p id={bodyId}>{text}</p>
        <div className="row">
          <button ref={cancel} type="button" className="bordered" onClick={() => onAnswer(false)}>
            {tr('confirm.no')}
          </button>
          <button type="button" className="primary" onClick={() => onAnswer(true)}>
            {yes ?? tr('confirm.yes')}
          </button>
        </div>
      </div>
    </>
  );
}
