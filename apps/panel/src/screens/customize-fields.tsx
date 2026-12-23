// One setting of a section as a field (spec 13.4), made from the theme's own schema: text, long text, number,
// range, checkbox, select, colour, link and picture. A value a person cannot break the page with is all this
// draws; whether it fits is the server's to say, and it names the field it refused.
import { useId, useState, type ChangeEvent, type ReactElement } from 'react';
import type { Setting, Staged } from '../api/theme-editor-schemas.ts';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { usePanel } from '../ui/context.tsx';
import type { Lang } from '../lib/i18n.ts';
import { LocalizedField } from './customize-localized.tsx';

const MAX_IMAGE = 2 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export interface FieldEnv {
  /** The preview host a stored picture is shown from (`/assets/<version>/<name>` lives there), if one is open. */
  readonly assetOrigin: string | undefined;
  /** The version being edited: a picture of the theme's own (`/assets/<name>`, no version) is this version's file. */
  readonly assetVersion: string;
  readonly upload: (file: File) => Promise<Staged | undefined>;
  readonly localPicture: (path: string) => string | undefined;
  readonly disabled: boolean;
}

export const say = (words: { readonly ar: string; readonly en: string }, lang: Lang): string => words[lang];

function text(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

interface ImageValue {
  readonly src?: string;
  readonly asset?: string;
  readonly alt?: string;
  readonly width?: number;
  readonly height?: number;
}

const OWN_ASSET = /^\/assets\/([A-Za-z0-9][A-Za-z0-9._-]{0,120})$/u;

/** Where a stored picture is read from: the theme's own file, named without a version, is under the edited version. */
export function storedPath(src: string, version: string): string {
  const name = OWN_ASSET.exec(src)?.[1];
  return name === undefined ? src : `/assets/${encodeURIComponent(version)}/${name}`;
}

function imageOf(value: unknown): ImageValue | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
}

function ImageField({ setting, value, onChange, env, error }: FieldProps): ReactElement {
  const { tr, lang } = usePanel();
  const input = useId();
  const image = imageOf(value);
  const shown = image?.asset !== undefined ? env.localPicture(image.asset) : image?.src === undefined || env.assetOrigin === undefined ? undefined : `${env.assetOrigin}${storedPath(image.src, env.assetVersion)}`;
  const label = say(setting.label, lang);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  async function choose(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      setProblem(tr('customize.image.wrongType'));
    } else if (file.size > MAX_IMAGE) {
      setProblem(tr('customize.image.tooBig'));
    } else {
      setProblem(undefined);
      const staged = await env.upload(file);
      if (staged !== undefined) onChange({ asset: staged.path, alt: image?.alt ?? '', width: staged.width, height: staged.height });
    }
  }

  return (
    <div className="field cz-image" role="group" aria-label={label}>
      <span className="cz-image-label">{label}</span>
      <div className="cz-image-row">
        {shown === undefined ? <span className="cz-thumb empty">{tr('customize.image.none')}</span> : <img className="cz-thumb" src={shown} alt="" />}
        <div className="cz-image-actions">
          <label className="btn bordered" htmlFor={input}>
            {image === undefined ? tr('customize.image.upload') : tr('customize.image.replace')}
          </label>
          <input id={input} className="sr-only" type="file" accept={IMAGE_TYPES.join(',')} disabled={env.disabled} onChange={(event) => void choose(event)} />
          {image === undefined ? null : (
            <button type="button" className="bordered" disabled={env.disabled} onClick={() => onChange('')}>
              {tr('customize.image.remove')}
            </button>
          )}
        </div>
      </div>
      {image?.asset === undefined ? null : <p className="hint">{tr('customize.image.pending')}</p>}
      {image === undefined ? null : <TextField label={tr('customize.image.alt')} value={image.alt ?? ''} onChange={(alt) => onChange({ ...image, alt })} disabled={env.disabled} maxLength={300} />}
      <p className="hint">{tr('customize.image.hint')}</p>
      {problem === undefined && error === undefined ? null : (
        <p className="field-error" role="alert">
          {problem ?? error}
        </p>
      )}
    </div>
  );
}

export interface FieldProps {
  readonly setting: Setting;
  readonly value: unknown;
  readonly onChange: (value: unknown) => void;
  readonly env: FieldEnv;
  readonly error: string | undefined;
}

export function SettingField(props: FieldProps): ReactElement {
  const { setting, value, onChange, env, error } = props;
  const { lang } = usePanel();
  const label = say(setting.label, lang);
  const hint = setting.info === undefined || setting.info.en === '' ? undefined : say(setting.info, lang);
  const current = value === undefined ? setting.default : value;
  switch (setting.type) {
    case 'text':
    case 'richtext':
      return <LocalizedField label={label} hint={hint} error={error} value={current} onChange={onChange} disabled={env.disabled} multiline={false} />;
    case 'textarea':
      return <LocalizedField label={label} hint={hint} error={error} value={current} onChange={onChange} disabled={env.disabled} multiline />;
    case 'product':
    case 'collection':
    case 'content_type':
      return <TextField label={label} hint={hint} error={error} value={text(current)} onChange={onChange} disabled={env.disabled} maxLength={5000} />;
    case 'url':
      return <TextField label={label} hint={hint} error={error} value={text(current)} onChange={onChange} disabled={env.disabled} dir="ltr" maxLength={2000} placeholder="https://" />;
    case 'number':
      return (
        <TextField
          label={label}
          hint={hint}
          error={error}
          value={text(current)}
          inputMode="decimal"
          disabled={env.disabled}
          dir="ltr"
          onChange={(next) => {
            const parsed = Number(next);
            onChange(next.trim() === '' || !Number.isFinite(parsed) ? 0 : parsed);
          }}
        />
      );
    case 'range':
      return <RangeField {...props} label={label} />;
    case 'checkbox':
      return <CheckField label={label} checked={current === true} onChange={onChange} />;
    case 'select':
      return (
        <SelectField label={label} value={text(current)} onChange={onChange} error={error}>
          {(setting.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {say(option.label, lang)}
            </option>
          ))}
        </SelectField>
      );
    case 'color':
      return <ColourField {...props} label={label} />;
    case 'image_picker':
      return <ImageField {...props} />;
  }
}

function RangeField({ setting, value, onChange, env, label, error }: FieldProps & { readonly label: string }): ReactElement {
  const id = useId();
  const current = typeof value === 'number' ? value : typeof setting.default === 'number' ? setting.default : (setting.min ?? 0);
  return (
    <div className="field cz-range">
      <label htmlFor={id}>{label}</label>
      <div className="cz-range-row">
        <input id={id} type="range" min={setting.min} max={setting.max} step={setting.step ?? 1} value={current} disabled={env.disabled} aria-invalid={error === undefined ? undefined : true} onChange={(event) => onChange(Number(event.target.value))} />
        <output htmlFor={id} dir="ltr">
          {current}
          {setting.unit}
        </output>
      </div>
      {error === undefined ? null : (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function ColourField({ setting, value, onChange, env, label, error }: FieldProps & { readonly label: string }): ReactElement {
  const id = useId();
  const current = typeof value === 'string' ? value : typeof setting.default === 'string' ? setting.default : '';
  const valid = /^#[0-9a-fA-F]{6}$/u.test(current);
  return (
    <div className="field cz-colour">
      <label htmlFor={id}>{label}</label>
      <div className="cz-colour-row">
        <input type="color" aria-label={label} value={valid ? current : '#000000'} disabled={env.disabled} onChange={(event) => onChange(event.target.value)} />
        <input id={id} type="text" dir="ltr" value={current} maxLength={7} disabled={env.disabled} aria-invalid={error === undefined && (valid || current === '') ? undefined : true} onChange={(event) => onChange(event.target.value)} />
      </div>
      {error === undefined ? null : (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
