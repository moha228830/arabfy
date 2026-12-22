// The customizer's moves and its calls (spec 13.4, 11.4.1): the working state, what was selected, saving the
// edit as a draft that starts from the version the screen opened on (`base`), publishing it through the approval
// window and discarding it.
// A save that the gate refuses keeps the merchant's changes and shows the verdict; a draft that moved under
// him (`theme.draft_moved`) is never overwritten: the screen says so and offers a reload.
import { useCallback, useMemo, useRef, useState } from 'react';
import { ApiError } from '../api/http.ts';
import type { EditorState, Problem, Staged } from '../api/theme-editor-schemas.ts';
import { initialState, isDirty, toEdit, type EditState, type Scope } from '../lib/customize-state.ts';
import { useConfirm } from './confirm.tsx';
import { usePanel, useStore } from './context.tsx';
import { useAction } from './use-action.ts';

export type Selection = { readonly kind: 'section'; readonly template: string; readonly id: string } | { readonly kind: 'fixed'; readonly id: string } | { readonly kind: 'theme' };

export interface Verdict {
  readonly problems: readonly Problem[];
}

/** The server's refusals of an edit by the path they name: `pages.index.hero.heading` -> its code. */
export type FieldProblems = Readonly<Record<string, string>>;

export type ContainerSelection = Exclude<Selection, { readonly kind: 'theme' }>;
export type ContainerScope = Exclude<Scope, { readonly kind: 'theme' }>;

export function scopeOf(selection: ContainerSelection): ContainerScope {
  return selection.kind === 'section' ? { kind: 'section', template: selection.template, id: selection.id } : { kind: 'fixed', id: selection.id };
}

function problemsOf(error: unknown): FieldProblems {
  if (!(error instanceof ApiError) || error.code !== 'theme_editor.edit_invalid') return {};
  const problems = error.details?.['problems'];
  if (!Array.isArray(problems)) return {};
  return Object.fromEntries(problems.flatMap((p: unknown) => (typeof p === 'object' && p !== null && 'path' in p && 'code' in p ? [[String(p.path), String(p.code)] as const] : [])));
}

export function useCustomizer(loaded: EditorState, reload: () => void) {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [baseline, setBaseline] = useState<EditState>(() => initialState(loaded.view));
  const [state, setState] = useState<EditState>(baseline);
  const [base, setBase] = useState(loaded.base);
  const [selection, setSelection] = useState<Selection | undefined>(undefined);
  const [verdict, setVerdict] = useState<Verdict | undefined>(undefined);
  const staged = useRef(new Map<string, string>());
  const saving = useAction();
  const publishing = useAction();
  const asking = useConfirm();
  const [reviewing, setReviewing] = useState(false);

  const dirty = useMemo(() => isDirty(baseline, state), [baseline, state]);
  const edit = (change: (was: EditState) => EditState): void => {
    setState(change);
    if (saving.error !== undefined) saving.clear();
  };

  const save = useCallback(async (): Promise<boolean> => {
    const change = toEdit(baseline, state);
    if (change === undefined) return false;
    const saved = await saving.run(() => api.themeEditor.save(store.id, { base: base.versionId, edit: change }));
    if (saved === undefined) return false;
    if (saved.status === 'failed') {
      setVerdict({ problems: saved.problems });
      return false;
    }
    setVerdict(undefined);
    setBaseline(state);
    setBase({ versionId: saved.versionId, kind: 'working', publishedId: base.publishedId });
    notify(tr('customize.saved'));
    return true;
  }, [api, base, baseline, notify, saving, state, store.id, tr]);

  const undo = (): void => {
    setState(baseline);
    setVerdict(undefined);
    saving.clear();
    notify(tr('customize.undone'));
  };

  /** «انشر» opens the approval window; nothing goes live until its own button is pressed. */
  const review = (): void => {
    publishing.clear();
    setReviewing(true);
  };

  const publish = async (approval: { readonly products: readonly string[]; readonly pages: readonly string[] }): Promise<void> => {
    const chosen = approval.products.length + approval.pages.length > 0 ? approval : undefined;
    const done = await publishing.run(() => api.themeEditor.publish(store.id, base.versionId, chosen));
    // Whatever the answer, the window has done its part: a refusal is read on the screen, where its banner offers the way on.
    setReviewing(false);
    if (done === undefined) return;
    const { products, pages, failed } = done.approved;
    notify(failed > 0 ? tr('customize.review.done.partial', { count: failed }) : products + pages > 0 ? tr('customize.review.done.with', { products, pages }) : tr('customize.published'));
    reload();
  };

  const discard = async (): Promise<void> => {
    if (!(await asking.ask(tr('customize.discard.ask'), tr('customize.discard.yes')))) return;
    const done = await publishing.run(async () => {
      await api.themeEditor.discard(store.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('customize.discarded'));
    reload();
  };

  const upload = (file: File): Promise<Staged | undefined> =>
    saving.run(async () => {
      const result = await api.themeEditor.upload(store.id, { bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name, contentType: file.type });
      staged.current.set(result.path, URL.createObjectURL(file));
      return result;
    });

  const fieldProblems = useMemo(() => problemsOf(saving.error), [saving.error]);
  const moved = [saving.error, publishing.error].some((error) => error instanceof ApiError && error.code === 'theme.draft_moved');

  return {
    state,
    base,
    dirty,
    selection,
    select: setSelection,
    edit,
    save,
    undo,
    review,
    reviewing,
    cancelReview: () => setReviewing(false),
    publish,
    discard,
    upload,
    localPicture: (path: string): string | undefined => staged.current.get(path),
    saving,
    publishing,
    verdict,
    fieldProblems,
    moved,
    confirmDialog: asking.dialog,
    locked: loaded.locked,
    canSave: loaded.canSave && !loaded.locked,
  };
}
