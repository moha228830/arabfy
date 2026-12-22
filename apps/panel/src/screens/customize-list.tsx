// The left column of the customizer in its list mode (spec 13.4): the page picker, the sections of the page in
// order (move up or down by button or by drag, hide, remove, open), the layout sections, the design settings,
// and the way to add a section. Everything is a real button with a name, so a keyboard does all of it.
import { useState, type DragEvent, type ReactElement } from 'react';
import type { SectionType } from '../api/theme-editor-schemas.ts';
import { addSection, moveSection, removeSection, setDisabled, type EditState } from '../lib/customize-state.ts';
import { isMessageKey } from '../lib/i18n.ts';
import { usePanel } from '../ui/context.tsx';
import { say } from './customize-fields.tsx';
import type { Selection } from '../ui/use-customizer.ts';

export interface ListProps {
  readonly state: EditState;
  readonly template: string;
  readonly setTemplate: (template: string) => void;
  readonly sectionTypes: readonly SectionType[];
  readonly edit: (change: (was: EditState) => EditState) => void;
  readonly select: (selection: Selection) => void;
  readonly disabled: boolean;
}

export function pageName(tr: ReturnType<typeof usePanel>['tr'], template: string): string {
  const key = `customize.page.${template}`;
  if (isMessageKey(key)) return tr(key);
  // An alternate template `<base>.<suffix>` with no words of its own reads as its base page, then the suffix.
  const dot = template.indexOf('.');
  const baseKey = `customize.page.${template.slice(0, dot)}`;
  return dot > 0 && isMessageKey(baseKey) ? `${tr(baseKey)} (${template.slice(dot + 1)})` : template;
}

function AddSection({ types, onPick, disabled }: { readonly types: readonly SectionType[]; readonly onPick: (type: SectionType) => void; readonly disabled: boolean }): ReactElement {
  const { tr, lang } = usePanel();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" className="bordered cz-add" disabled={disabled} onClick={() => setOpen(true)}>
        + {tr('customize.add')}
      </button>
    );
  }
  return (
    <div className="card cz-add-panel" role="group" aria-label={tr('customize.add.pick')}>
      <strong>{tr('customize.add.pick')}</strong>
      {types.length === 0 ? <p className="hint">{tr('customize.add.none')}</p> : null}
      <ul>
        {types.map((type) => (
          <li key={type.type}>
            <button
              type="button"
              className="bordered"
              onClick={() => {
                onPick(type);
                setOpen(false);
              }}
            >
              {say(type.name, lang)}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={() => setOpen(false)}>
        {tr('customize.add.cancel')}
      </button>
    </div>
  );
}

export function SectionList({ state, template, setTemplate, sectionTypes, edit, select, disabled }: ListProps): ReactElement {
  const { tr, lang } = usePanel();
  const [dragging, setDragging] = useState<string | undefined>(undefined);
  const page = state.pages.find((p) => p.template === template) ?? state.pages[0];
  const sections = page?.sections ?? [];

  function drop(event: DragEvent, targetId: string): void {
    event.preventDefault();
    const from = sections.findIndex((s) => s.id === dragging);
    const to = sections.findIndex((s) => s.id === targetId);
    setDragging(undefined);
    if (from !== -1 && to !== -1 && from !== to) edit((was) => moveSection(was, template, dragging ?? '', to - from));
  }

  return (
    <div className="cz-list">
      <div className="field">
        <label htmlFor="cz-page">{tr('customize.page')}</label>
        <select id="cz-page" value={page?.template ?? ''} onChange={(event) => setTemplate(event.target.value)}>
          {state.pages.map((p) => (
            <option key={p.template} value={p.template}>
              {pageName(tr, p.template)}
            </option>
          ))}
        </select>
      </div>

      <h2>{tr('customize.sections')}</h2>
      {sections.length === 0 ? <p className="hint">{tr('customize.sections.empty')}</p> : null}
      <ol className="cz-sections" aria-label={tr('customize.sections')}>
        {sections.map((section, index) => {
          const name = say(section.name, lang);
          return (
            <li
              key={section.id}
              className={section.disabled ? 'cz-row off' : 'cz-row'}
              data-section={section.id}
              draggable={!disabled}
              onDragStart={() => setDragging(section.id)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => drop(event, section.id)}
              onDragEnd={() => setDragging(undefined)}
            >
              <button type="button" className="cz-pick" aria-label={tr('customize.edit', { name })} onClick={() => select({ kind: 'section', template, id: section.id })}>
                <span className="cz-grip" aria-hidden="true">
                  ⋮⋮
                </span>
                <span className="cz-name">{name}</span>
                {section.core ? <span className="pill">{tr('customize.core')}</span> : null}
                {section.disabled ? <span className="pill warn">{tr('customize.hidden')}</span> : null}
              </button>
              <span className="cz-actions">
                <button type="button" className="bordered" aria-label={tr('customize.moveUp', { name })} disabled={disabled || index === 0} onClick={() => edit((was) => moveSection(was, template, section.id, -1))}>
                  ↑
                </button>
                <button type="button" className="bordered" aria-label={tr('customize.moveDown', { name })} disabled={disabled || index === sections.length - 1} onClick={() => edit((was) => moveSection(was, template, section.id, 1))}>
                  ↓
                </button>
                {section.core ? null : (
                  <>
                    <button type="button" className="bordered" aria-pressed={section.disabled} aria-label={tr(section.disabled ? 'customize.show' : 'customize.hide', { name })} disabled={disabled} onClick={() => edit((was) => setDisabled(was, template, section.id, !section.disabled))}>
                      {section.disabled ? '◌' : '●'}
                    </button>
                    <button type="button" className="bordered" aria-label={tr('customize.remove', { name })} disabled={disabled} onClick={() => edit((was) => removeSection(was, template, section.id))}>
                      ×
                    </button>
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <AddSection types={sectionTypes.filter((type) => type.addable)} disabled={disabled} onPick={(type) => edit((was) => addSection(was, template, type))} />

      {state.fixed.length === 0 ? null : (
        <>
          <h2>{tr('customize.layout')}</h2>
          <ul className="cz-sections" aria-label={tr('customize.layout')}>
            {state.fixed.map((section) => (
              <li key={section.id} className="cz-row" data-fixed={section.id}>
                <button type="button" className="cz-pick" aria-label={tr('customize.edit', { name: say(section.name, lang) })} onClick={() => select({ kind: 'fixed', id: section.id })}>
                  <span className="cz-name">{say(section.name, lang)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>{tr('customize.theme')}</h2>
      <p className="hint">{tr('customize.theme.hint')}</p>
      <button type="button" className="bordered cz-theme" onClick={() => select({ kind: 'theme' })}>
        {tr('customize.theme')}
      </button>
    </div>
  );
}
