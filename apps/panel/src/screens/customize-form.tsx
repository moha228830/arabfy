// The form of the section, layout section or theme settings the merchant picked (spec 13.4): its fields from
// the theme's schema, and its blocks (add, move, remove) when the schema has them.
import type { ReactElement } from 'react';
import type { Section, SectionType, Setting, Values } from '../api/theme-editor-schemas.ts';
import { addBlock, moveBlock, removeBlock, setValue, type EditState, type Scope } from '../lib/customize-state.ts';
import { usePanel } from '../ui/context.tsx';
import { SettingField, say, type FieldEnv } from './customize-fields.tsx';

export interface FormProps {
  readonly state: EditState;
  readonly edit: (change: (was: EditState) => EditState) => void;
  readonly env: FieldEnv;
  readonly problems: Readonly<Record<string, string>>;
}

function Fields({ settings, values, scope, path, form }: { readonly settings: readonly Setting[]; readonly values: Values; readonly scope: Scope; readonly path: string; readonly form: FormProps }): ReactElement {
  const { tr } = usePanel();
  if (settings.length === 0) return <p className="hint">{tr('customize.noSettings')}</p>;
  return (
    <>
      {settings.map((setting) => (
        <SettingField
          key={setting.id}
          setting={setting}
          value={values[setting.id]}
          env={form.env}
          error={form.problems[`${path}.${setting.id}`] === undefined ? undefined : tr('customize.field.invalid')}
          onChange={(next) => form.edit((was) => setValue(was, scope, setting.id, next))}
        />
      ))}
    </>
  );
}

function Blocks({ section, type, scope, path, form }: { readonly section: Section; readonly type: SectionType; readonly scope: Exclude<Scope, { kind: 'theme' }>; readonly path: string; readonly form: FormProps }): ReactElement | null {
  const { tr, lang } = usePanel();
  if (type.blocks.length === 0) return null;
  const full = type.maxBlocks !== undefined && section.blocks.length >= type.maxBlocks;
  return (
    <section className="cz-blocks" aria-label={tr('customize.blocks')}>
      <h3>{tr('customize.blocks')}</h3>
      {section.blocks.length === 0 ? <p className="hint">{tr('customize.blocks.empty')}</p> : null}
      <ol>
        {section.blocks.map((block, index) => {
          const schema = type.blocks.find((b) => b.type === block.type);
          const name = schema === undefined ? block.type : say(schema.name, lang);
          const title = tr('customize.block.label', { name, n: index + 1 });
          return (
            <li key={block.id} className="card cz-block" data-block={block.id}>
              <div className="cz-block-head">
                <strong>{title}</strong>
                <span className="spacer" />
                <button type="button" className="bordered" aria-label={tr('customize.moveUp', { name: title })} disabled={form.env.disabled || index === 0} onClick={() => form.edit((was) => moveBlock(was, scope, block.id, -1))}>
                  ↑
                </button>
                <button type="button" className="bordered" aria-label={tr('customize.moveDown', { name: title })} disabled={form.env.disabled || index === section.blocks.length - 1} onClick={() => form.edit((was) => moveBlock(was, scope, block.id, 1))}>
                  ↓
                </button>
                <button type="button" className="bordered" aria-label={tr('customize.remove', { name: title })} disabled={form.env.disabled} onClick={() => form.edit((was) => removeBlock(was, scope, block.id))}>
                  ×
                </button>
              </div>
              <Fields settings={schema?.settings ?? []} values={block.settings} scope={{ ...scope, blockId: block.id }} path={`${path}.${block.id}`} form={form} />
            </li>
          );
        })}
      </ol>
      <div className="actions">
        {type.blocks.map((block) => (
          <button key={block.type} type="button" className="bordered" disabled={form.env.disabled || full} onClick={() => form.edit((was) => addBlock(was, scope, type, block.type))}>
            {tr('customize.blocks.add', { name: say(block.name, lang) })}
          </button>
        ))}
      </div>
      {full ? <p className="hint">{tr('customize.blocks.full')}</p> : null}
    </section>
  );
}

export function SectionForm({ section, type, scope, path, form }: { readonly section: Section; readonly type: SectionType | undefined; readonly scope: Exclude<Scope, { kind: 'theme' }>; readonly path: string; readonly form: FormProps }): ReactElement {
  return (
    <div className="cz-form" data-form={section.id}>
      <Fields settings={type?.settings ?? []} values={section.settings} scope={scope} path={path} form={form} />
      {type === undefined ? null : <Blocks section={section} type={type} scope={scope} path={path} form={form} />}
    </div>
  );
}

export function ThemeForm({ groups, form }: { readonly groups: readonly { readonly name: { readonly ar: string; readonly en: string }; readonly settings: readonly Setting[] }[]; readonly form: FormProps }): ReactElement {
  const { tr, lang } = usePanel();
  if (groups.length === 0) return <p className="hint">{tr('customize.theme.empty')}</p>;
  return (
    <div className="cz-form" data-form="theme">
      {groups.map((group) => (
        <fieldset key={group.name.en} className="cz-group">
          <legend>{say(group.name, lang)}</legend>
          <Fields settings={group.settings} values={form.state.theme} scope={{ kind: 'theme' }} path="theme" form={form} />
        </fieldset>
      ))}
    </div>
  );
}
