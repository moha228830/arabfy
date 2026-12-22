// A text setting written once per language (spec 11.4.1): two inputs, Arabic and English, each in its own
// direction. The stored value is a plain string (the old form: one text for both languages) or `{ ar, en }`;
// both are read, and a change is always saved as `{ ar, en }` so each page says what was typed for it.
import { useId, type ReactElement } from 'react';
import { localizedOf, localizedToStore } from '../lib/localized-text.ts';
import { TextField } from '../ui/fields.tsx';
import { usePanel } from '../ui/context.tsx';

export function LocalizedField(props: {
  readonly label: string;
  readonly hint: string | undefined;
  readonly error: string | undefined;
  readonly value: unknown;
  readonly onChange: (value: unknown) => void;
  readonly disabled: boolean;
  readonly multiline: boolean;
}): ReactElement {
  const { tr } = usePanel();
  const { label, hint, error, value, onChange, disabled, multiline } = props;
  const base = useId();
  const current = localizedOf(value);
  const change = (language: 'ar' | 'en', text: string): void => onChange(localizedToStore({ ...current, [language]: text }));
  return (
    <div className="field cz-localized" role="group" aria-labelledby={`${base}-label`} data-localized>
      <span className="cz-localized-label" id={`${base}-label`}>
        {label}
      </span>
      {hint === undefined ? null : <p className="hint">{hint}</p>}
      <TextField label={tr('customize.lang.ar')} value={current.ar} onChange={(text) => change('ar', text)} disabled={disabled} dir="rtl" lang="ar" maxLength={5000} multiline={multiline} invalid={error !== undefined} />
      <TextField label={tr('customize.lang.en')} value={current.en} onChange={(text) => change('en', text)} disabled={disabled} dir="ltr" lang="en" maxLength={5000} multiline={multiline} invalid={error !== undefined} />
      {error === undefined ? null : (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
