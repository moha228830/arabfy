// «تخصيص المتجر» / Customize store (spec 13.4, 11.4.1): the merchant changes how the store looks without the
// model, the way Shopify's customizer works. Beside the list of the page's sections and the form of the one
// picked, the store's working draft is shown live. A save is a new version through the gate that becomes the
// working draft; nothing reaches shoppers until the merchant publishes. The screen is read-only while a build
// runs, and a draft that moved under him is never overwritten.
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import type { CustomizeConfirm } from '../lib/router.ts';
import { ApiError } from '../api/http.ts';
import type { EditorState, SectionType } from '../api/theme-editor-schemas.ts';
import { messageOf } from '../ui/errors.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { scopeOf, useCustomizer, type Selection } from '../ui/use-customizer.ts';
import { SectionForm, ThemeForm, type FormProps } from './customize-form.tsx';
import { Banner } from './customize-banner.tsx';
import { HistoryDrawer } from './customize-history.tsx';
import { SectionList, pageName } from './customize-list.tsx';
import { ReviewDialog } from './customize-review.tsx';
import { PreviewPane } from './customize-preview.tsx';
import { say } from './customize-fields.tsx';

function Detail({ selection, loaded, form, back }: { readonly selection: Selection; readonly loaded: EditorState; readonly form: FormProps; readonly back: () => void }): ReactElement {
  const { tr, lang } = usePanel();
  const types: ReadonlyMap<string, SectionType> = new Map(loaded.view.sectionTypes.map((type) => [type.type, type]));
  let title = tr('customize.theme');
  let body: ReactElement;
  if (selection.kind === 'theme') {
    body = <ThemeForm groups={loaded.view.theme.groups} form={form} />;
  } else {
    const section = selection.kind === 'section' ? form.state.pages.find((p) => p.template === selection.template)?.sections.find((s) => s.id === selection.id) : form.state.fixed.find((s) => s.id === selection.id);
    if (section === undefined) return <p className="hint">{tr('customize.sections.empty')}</p>;
    title = say(section.name, lang);
    const path = selection.kind === 'section' ? `pages.${selection.template}.${section.id}` : `fixed.${section.id}`;
    body = <SectionForm section={section} type={types.get(section.type)} scope={scopeOf(selection)} path={path} form={form} />;
  }
  return (
    <div className="cz-detail">
      <div className="cz-detail-head">
        <button type="button" className="bordered" onClick={back}>
          ← {tr('customize.back')}
        </button>
        <h2>{title}</h2>
      </div>
      {body}
    </div>
  );
}

function Editor({ loaded, reload, pending, consume }: { readonly loaded: EditorState; readonly reload: () => void; readonly pending: CustomizeConfirm | undefined; readonly consume: () => void }): ReactElement {
  const { tr, lang } = usePanel();
  const c = useCustomizer(loaded, reload);
  const [template, setTemplate] = useState(() => loaded.view.pages.find((p) => p.template === 'index')?.template ?? loaded.view.pages[0]?.template ?? 'index');
  const [origin, setOrigin] = useState<string | undefined>(undefined);
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const [history, setHistory] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const store = useStore();
  const mayWrite = store.scopes.includes('write_themes');
  const onOrigin = useCallback((next: string | undefined) => setOrigin(next), []);
  const busy = c.saving.busy || c.publishing.busy;
  const disabled = !c.canSave || busy;
  const form: FormProps = {
    state: c.state,
    edit: c.edit,
    problems: c.fieldProblems,
    env: { assetOrigin: origin, assetVersion: c.base.versionId, upload: c.upload, localPicture: c.localPicture, disabled },
  };
  const savedAsDraft = c.base.kind === 'working';

  // The preview bar sends the merchant here to publish or discard: the question opens, the action waits for his answer, and
  // the address is cleaned so a reload does not ask again.
  useEffect(() => {
    if (pending === undefined) return;
    consume();
    window.history.replaceState(null, '', `#/stores/${encodeURIComponent(store.id)}/customize`);
    if (!mayWrite || !loaded.canSave) setRefusal(tr('customize.confirm.noRight'));
    else if (loaded.locked) setRefusal(tr('customize.confirm.locked'));
    else if (!savedAsDraft) setRefusal(tr('customize.confirm.noDraft'));
    else if (pending === 'publish') c.review();
    else void c.discard();
    // Runs once, for the word the screen was opened with.
  }, []);

  return (
    <div className="cz" data-tab={tab}>
      {c.moved ? (
        <Banner title={tr('customize.moved.title')} body={tr('customize.moved.body')}>
          <button type="button" className="primary" onClick={reload}>
            {tr('customize.moved.reload')}
          </button>
        </Banner>
      ) : null}
      {c.locked ? <Banner title={tr('customize.locked.title')} body={tr('customize.locked.body')} /> : c.canSave ? null : <Banner title={tr('customize.readonly.title')} body={tr('customize.readonly.body')} />}
      {refusal === undefined ? null : (
        <p className="notice warn" role="alert" data-refused="confirm">
          {refusal}
        </p>
      )}
      <p className="hint cz-state" data-base={c.base.kind}>
        {tr(savedAsDraft ? 'customize.state.working' : 'customize.state.published')}
      </p>

      <div className="cz-bar" role="toolbar" aria-label={tr('customize.title')}>
        <span className={c.dirty ? 'pill warn' : 'pill'} role="status">
          {tr(c.dirty ? 'customize.unsaved' : 'customize.clean')}
        </span>
        <div className="spacer" />
        <button type="button" disabled={!c.dirty || busy} onClick={c.undo}>
          {tr('customize.undo')}
        </button>
        <button type="button" className="primary" disabled={!c.canSave || !c.dirty || busy} onClick={() => void c.save()}>
          {c.saving.busy ? tr('customize.saving') : tr('customize.save')}
        </button>
        <button type="button" className="bordered" disabled={busy} onClick={() => setHistory(true)}>
          {tr('customize.history')}
        </button>
        {savedAsDraft && c.canSave ? (
          <>
            <button type="button" className="bordered" disabled={c.dirty || busy} title={c.dirty ? tr('customize.publish.needSave') : undefined} onClick={c.review}>
              {tr('customize.publish')}
            </button>
            <button type="button" disabled={busy} onClick={() => void c.discard()}>
              {tr('customize.discard')}
            </button>
          </>
        ) : null}
      </div>
      <ErrorNotice error={c.saving.error instanceof ApiError && c.saving.error.code === 'theme_editor.edit_invalid' ? undefined : c.saving.error} />
      {c.saving.error instanceof ApiError && c.saving.error.code === 'theme_editor.edit_invalid' ? (
        <p className="notice error" role="alert">
          <strong>{tr('customize.invalid.title')}</strong> {messageOf(lang, c.saving.error)}
        </p>
      ) : null}
      <ErrorNotice error={c.publishing.error} />
      {c.verdict === undefined ? null : <Verdict verdict={c.verdict} />}

      <div className="cz-tabs" role="group" aria-label={tr('customize.tabs')}>
        {(['edit', 'preview'] as const).map((name) => (
          <button key={name} type="button" className="bordered" aria-pressed={tab === name} onClick={() => setTab(name)}>
            {tr(name === 'edit' ? 'customize.tab.edit' : 'customize.tab.preview')}
          </button>
        ))}
      </div>

      <div className="cz-layout">
        <aside className="cz-side" aria-label={tr('customize.edit', { name: pageName(tr, template) })}>
          <fieldset className="cz-fieldset" disabled={disabled}>
            {c.selection === undefined ? (
              <SectionList state={c.state} template={template} setTemplate={setTemplate} sectionTypes={loaded.view.sectionTypes} edit={c.edit} select={c.select} disabled={disabled} />
            ) : (
              <Detail selection={c.selection} loaded={loaded} form={form} back={() => c.select(undefined)} />
            )}
          </fieldset>
        </aside>
        <PreviewPane versionId={c.base.versionId} template={template} onOrigin={onOrigin} />
      </div>
      {history ? <HistoryDrawer base={c.base.versionId} locked={c.locked} canSave={loaded.canSave} dirty={c.dirty} onClose={() => setHistory(false)} onRestored={() => { setHistory(false); reload(); }} /> : null}
      {c.reviewing ? <ReviewDialog versionId={c.base.versionId} busy={c.publishing.busy} onPublish={(approval) => void c.publish(approval)} onCancel={c.cancelReview} /> : null}
      {c.confirmDialog}
    </div>
  );
}

function Verdict({ verdict }: { readonly verdict: NonNullable<ReturnType<typeof useCustomizer>['verdict']> }): ReactElement {
  const { tr, lang } = usePanel();
  return (
    <div className="notice error cz-verdict" role="alert">
      <div>
        <strong>{tr('customize.verdict.failed')}</strong>
        <ul>
          {verdict.problems.map((problem, index) => (
            <li key={`${problem.code}:${String(index)}`}>
              {say(problem.message, lang)}
              {problem.file === undefined || problem.file === null ? null : <small> ({tr('customize.verdict.in', { file: problem.file })})</small>}
            </li>
          ))}
        </ul>
        <p className="hint">{tr('customize.verdict.hint')}</p>
      </div>
    </div>
  );
}

export function CustomizeScreen({ confirm }: { readonly confirm?: CustomizeConfirm | undefined }): ReactElement {
  // The word the screen was opened with is answered once, whichever version the editor remounts on.
  const waiting = useRef(confirm);
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.themeEditor.get(store.id), `customize:${store.id}`);
  const missing = loader.load.state === 'error' && loader.load.error instanceof ApiError && loader.load.error.code === 'theme_editor.no_theme';
  return (
    <>
      <PageHead title={tr('customize.title')} />
      {missing ? (
        <Empty title={tr('customize.empty.title')} hint={tr('customize.empty.body')}>
          <a className="btn primary" href={`/#/p/${encodeURIComponent(store.id)}`}>
            {tr('customize.empty.go')}
          </a>
        </Empty>
      ) : (
        <Loaded loader={loader}>{(data) => <Editor key={data.base.versionId + String(data.locked)} loaded={data} reload={loader.reload} pending={waiting.current} consume={() => { waiting.current = undefined; }} />}</Loaded>
      )}
    </>
  );
}
