// A token or signing secret, shown once: copy it or lose it.
import type { ReactElement } from 'react';
import { usePanel } from '../ui/context.tsx';

export function SecretNotice({ label, value, id, onClose }: { readonly label: string; readonly value: string; readonly id: string; readonly onClose: () => void }): ReactElement {
  const { tr, notify } = usePanel();
  return (
    <div className="notice warn secret-box" role="status">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="text" readOnly dir="ltr" value={value} onFocus={(event) => event.target.select()} />
      <p className="hint">{tr('dev.secret.once')}</p>
      <div className="actions">
        <button
          type="button"
          className="bordered"
          onClick={() =>
            void globalThis.navigator.clipboard.writeText(value).then(
              () => notify(tr('dev.secret.copied')),
              // The clipboard may be refused (an insecure page); the value stays in the field to select by hand.
              () => undefined,
            )
          }
        >
          {tr('dev.secret.copy')}
        </button>
        <button type="button" className="bordered" onClick={onClose}>
          {tr('dev.secret.close')}
        </button>
      </div>
    </div>
  );
}
