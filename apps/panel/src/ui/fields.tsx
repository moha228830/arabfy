// A labelled field for the panel's own forms (the generated entry form has its own, form/form-renderer.tsx):
// the label is tied to the control, a hint and an error are tied to it by id, and an error is announced.
import { useId, type ReactElement, type ReactNode } from 'react';

interface Common {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string | undefined;
  /** Marks the control wrong without a line of its own, when another control carries the message. */
  readonly invalid?: boolean | undefined;
  readonly hint?: string | undefined;
  readonly dir?: 'ltr' | 'rtl' | undefined;
  readonly lang?: string | undefined;
  readonly required?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly inputMode?: 'decimal' | 'numeric' | 'text' | undefined;
  readonly placeholder?: string | undefined;
  readonly maxLength?: number | undefined;
  /** `date` for a day picker (the value is then `YYYY-MM-DD`), `datetime-local` for a day and time (`YYYY-MM-DDTHH:MM`). */
  readonly type?: 'text' | 'date' | 'datetime-local' | 'password' | undefined;
}

function ids(base: string, error: string | undefined, hint: string | undefined): { readonly error: string; readonly hint: string; readonly describedBy: string | undefined } {
  const parts = [hint === undefined ? undefined : `${base}-hint`, error === undefined ? undefined : `${base}-error`].filter((part) => part !== undefined);
  return { error: `${base}-error`, hint: `${base}-hint`, describedBy: parts.length === 0 ? undefined : parts.join(' ') };
}

export function TextField(props: Common & { readonly multiline?: boolean }): ReactElement {
  const base = useId();
  const { label, value, onChange, error, hint, multiline } = props;
  const names = ids(base, error, hint);
  const shared = {
    id: base,
    value,
    dir: props.dir,
    lang: props.lang,
    disabled: props.disabled,
    placeholder: props.placeholder,
    maxLength: props.maxLength,
    'aria-required': props.required === true ? (true as const) : undefined,
    'aria-invalid': error === undefined && props.invalid !== true ? undefined : (true as const),
    'aria-describedby': names.describedBy,
    onChange: (event: { readonly target: { readonly value: string } }) => onChange(event.target.value),
  };
  return (
    <div className="field">
      <label htmlFor={base}>{label}</label>
      {multiline === true ? <textarea rows={4} {...shared} /> : <input type={props.type ?? 'text'} inputMode={props.inputMode} autoComplete={props.type === 'password' ? 'off' : undefined} {...shared} />}
      {hint === undefined ? null : (
        <p className="hint" id={names.hint}>
          {hint}
        </p>
      )}
      {error === undefined ? null : (
        <p className="field-error" id={names.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function SelectField({ label, value, onChange, children, error }: { readonly label: string; readonly value: string; readonly onChange: (value: string) => void; readonly children: ReactNode; readonly error?: string | undefined }): ReactElement {
  const base = useId();
  return (
    <div className="field">
      <label htmlFor={base}>{label}</label>
      <select id={base} value={value} aria-invalid={error === undefined ? undefined : true} aria-describedby={error === undefined ? undefined : `${base}-error`} onChange={(event) => onChange(event.target.value)}>
        {children}
      </select>
      {error === undefined ? null : (
        <p className="field-error" id={`${base}-error`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function CheckField({ label, checked, onChange, disabled }: { readonly label: string; readonly checked: boolean; readonly onChange: (checked: boolean) => void; readonly disabled?: boolean | undefined }): ReactElement {
  const base = useId();
  return (
    <div className="field field-check">
      <input id={base} type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <label htmlFor={base}>{label}</label>
    </div>
  );
}
