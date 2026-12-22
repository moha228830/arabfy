// نافذة الاعتماد / The approval window (spec 11.4.1): before the working draft goes live it shows what changed
// against the published version (sections added, removed, hidden, shown or moved; how many settings and which; the
// new pictures) and lists what the AI left as drafts in the store's data, so the merchant approves them together
// with the design or leaves them as drafts. What is not chosen stays a draft. The server did the comparison.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import type { Changes, SectionRef } from '../api/theme-editor-schemas.ts';
import { pick } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Loaded } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { say } from './customize-fields.tsx';
import { pageName } from './customize-list.tsx';

export interface Approval {
  readonly products: readonly string[];
  readonly pages: readonly string[];
}

const flip = (list: readonly string[], id: string): string[] => (list.includes(id) ? list.filter((one) => one !== id) : [...list, id]);

function Group({ title, children }: { readonly title: string; readonly children: ReactNode }): ReactElement {
  return (
    <section className="cz-review-group">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function SectionNames({ title, sections, kind }: { readonly title: string; readonly sections: readonly SectionRef[]; readonly kind: string }): ReactElement | null {
  const { tr, lang } = usePanel();
  if (sections.length === 0) return null;
  const where = (ref: SectionRef): string => (ref.template === '(layout)' ? tr('customize.review.layoutPart') : pageName(tr, ref.template));
  return (
    <div data-change={kind}>
      <h4>{title}</h4>
      <ul>
        {sections.map((ref) => (
          <li key={`${ref.template}:${ref.id}`}>
            {say(ref.name, lang)} <small>({where(ref)})</small>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Summary({ summary }: { readonly summary: Changes['summary'] }): ReactElement {
  const { tr, lang } = usePanel();
  const { sections, settings, images } = summary;
  if (!summary.changed) return <p className="hint" data-change="none">{tr('customize.review.nothing')}</p>;
  const anySection = Object.values(sections).some((list) => list.length > 0);
  const pictures = images.added.length + images.changed.length + images.removed.length;
  return (
    <>
      {anySection ? (
        <Group title={tr('customize.review.sections')}>
          <SectionNames kind="added" title={tr('customize.review.added')} sections={sections.added} />
          <SectionNames kind="removed" title={tr('customize.review.removed')} sections={sections.removed} />
          <SectionNames kind="hidden" title={tr('customize.review.hidden')} sections={sections.hidden} />
          <SectionNames kind="shown" title={tr('customize.review.shown')} sections={sections.shown} />
          {sections.reordered.length === 0 ? null : (
            <div data-change="reordered">
              <h4>{tr('customize.review.reordered')}</h4>
              <ul>
                {sections.reordered.map((page) => (
                  <li key={page.template}>{pageName(tr, page.template)}</li>
                ))}
              </ul>
            </div>
          )}
        </Group>
      ) : null}
      {settings.count === 0 ? null : (
        <Group title={tr('customize.review.settings')}>
          <p data-change="settings">{tr('customize.review.settings.count', { count: settings.count })}</p>
          <ul>
            {settings.names.map((setting, index) => (
              <li key={`${say(setting.label, lang)}:${String(index)}`}>
                {setting.section === undefined ? say(setting.label, lang) : `${say(setting.section, lang)}: ${say(setting.label, lang)}`}
              </li>
            ))}
            {settings.count > settings.names.length ? <li>{tr('customize.review.settings.more')}</li> : null}
          </ul>
        </Group>
      )}
      {pictures === 0 ? null : (
        <Group title={tr('customize.review.images')}>
          <ul data-change="images">
            {images.added.length === 0 ? null : <li>{tr('customize.review.images.added', { count: images.added.length })}</li>}
            {images.changed.length === 0 ? null : <li>{tr('customize.review.images.changed', { count: images.changed.length })}</li>}
            {images.removed.length === 0 ? null : <li>{tr('customize.review.images.removed', { count: images.removed.length })}</li>}
          </ul>
        </Group>
      )}
    </>
  );
}

function Suggestions({ suggested, chosen, choose }: { readonly suggested: Changes['suggested']; readonly chosen: Approval; readonly choose: (next: Approval) => void }): ReactElement | null {
  const { tr, lang } = usePanel();
  const total = suggested.products.length + suggested.pages.length;
  if (total === 0) return null;
  const everything = chosen.products.length + chosen.pages.length === total;
  return (
    <Group title={tr('customize.review.suggested')}>
      <p className="hint">{tr('customize.review.suggested.hint')}</p>
      <label className="cz-check">
        <input type="checkbox" checked={everything} onChange={() => choose(everything ? { products: [], pages: [] } : { products: suggested.products.map((p) => p.id), pages: suggested.pages.map((p) => p.handle) })} />{' '}
        <strong>{tr('customize.review.suggested.all')}</strong>
      </label>
      {suggested.products.length === 0 ? null : (
        <fieldset className="cz-suggested" data-suggested="products">
          <legend>{tr('customize.review.suggested.products')}</legend>
          {suggested.products.map((product) => (
            <label key={product.id} className="cz-check">
              <input type="checkbox" checked={chosen.products.includes(product.id)} onChange={() => choose({ ...chosen, products: flip(chosen.products, product.id) })} /> {pick(lang, product.titleAr, product.titleEn)}
            </label>
          ))}
        </fieldset>
      )}
      {suggested.pages.length === 0 ? null : (
        <fieldset className="cz-suggested" data-suggested="pages">
          <legend>{tr('customize.review.suggested.pages')}</legend>
          {suggested.pages.map((page) => (
            <label key={page.handle} className="cz-check">
              <input type="checkbox" checked={chosen.pages.includes(page.handle)} onChange={() => choose({ ...chosen, pages: flip(chosen.pages, page.handle) })} /> {pick(lang, page.titleAr, page.titleEn)}
            </label>
          ))}
        </fieldset>
      )}
    </Group>
  );
}

export interface ReviewProps {
  /** The working draft's head, which this window was opened for; a draft that moved meanwhile is refused by the server. */
  readonly versionId: string;
  readonly busy: boolean;
  readonly onPublish: (approval: Approval) => void;
  readonly onCancel: () => void;
}

export function ReviewDialog({ versionId, busy, onPublish, onCancel }: ReviewProps): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.themeEditor.changes(store.id), `changes:${store.id}:${versionId}`);
  const [chosen, setChosen] = useState<Approval>({ products: [], pages: [] });
  const titleId = useId();
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    cancel.current?.focus();
    return () => before?.focus();
  }, []);

  const keys = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') onCancel();
  };
  const ready = loader.load.state === 'ready';

  return (
    <>
      <div className="cz-drawer-backdrop" aria-hidden="true" onClick={onCancel} />
      <div className="cz-review" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={keys}>
        <h2 id={titleId}>{tr('customize.review.title')}</h2>
        <p className="hint">{tr('customize.review.intro')}</p>
        <div className="cz-review-body">
          <Loaded loader={loader}>
            {(data) => (
              <>
                <Summary summary={data.summary} />
                <Suggestions suggested={data.suggested} chosen={chosen} choose={setChosen} />
              </>
            )}
          </Loaded>
        </div>
        <div className="row cz-review-actions">
          <button ref={cancel} type="button" className="bordered" onClick={onCancel}>
            {tr('customize.review.cancel')}
          </button>
          <button type="button" className="primary" disabled={!ready || busy} onClick={() => onPublish(chosen)}>
            {tr('customize.review.go')}
          </button>
        </div>
      </div>
    </>
  );
}
